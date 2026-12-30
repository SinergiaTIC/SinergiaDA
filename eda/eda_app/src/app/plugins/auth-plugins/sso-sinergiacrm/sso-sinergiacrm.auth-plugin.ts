import { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { lastValueFrom } from 'rxjs';
import { jwtDecode } from 'jwt-decode';
import { URL_SERVICES } from '@eda/configs/config';
import { AuthPluginResult, IAuthPlugin, IAuthPluginContext } from '../auth-plugin.interface';

const SSO_QUERY_PARAM = 't';
const SSO_CHECK_PARAM = 'sso_check';

/** Set once the CRM session has been verified in this page load (a reload verifies again). */
let crmSessionChecked = false;
const PARENT_REQUEST_MESSAGE = 'sda-sso-request';
const PARENT_RESPONSE_MESSAGE = 'sda-sso-token';
const PARENT_CHECK_REQUEST_MESSAGE = 'sda-sso-check';
const PARENT_CHECK_RESPONSE_MESSAGE = 'sda-sso-check-result';
const PARENT_HANDSHAKE_TIMEOUT_MS = 4000;
const SSO_BOUNCE_KEY = 'sda-sso-bounce';
const SSO_BOUNCE_TTL_MS = 60000;

/**
 * Single sign-on for users coming from SinergiaCRM.
 *
 * When the user already has a SinergiaCRM session, SinergiaDA gets them in
 * without asking for credentials:
 *  - if the signed token arrives in the URL (?t=...), it is exchanged directly;
 *  - if SinergiaDA is embedded in an iframe, it asks the parent page for a token;
 *  - otherwise the browser is sent to SinergiaCRM to start the flow.
 *
 * The token is always validated by the SinergiaDA API (signature, audience,
 * expiry and single use), never in the browser.
 */
export class SsoSinergiaCrmAuthPlugin implements IAuthPlugin {

    public type = 'sso-sinergiacrm';

    public async tryAuthenticate(
        route: ActivatedRouteSnapshot,
        state: RouterStateSnapshot,
        ctx: IAuthPluginContext
    ): Promise<AuthPluginResult> {

        const ssoCheck = this.readSsoCheckResult();
        if (ssoCheck) {
            this.stripSsoCheckFromUrl();
            if (ssoCheck === 'inactive') {
                ctx.userService.logout();
                return 'redirecting';
            }
        }

        // An incoming token is exchanged unless the current session already is the
        // SSO session of the same user (it is single use, so it is not wasted here).
        const tokenFromUrl = this.readTokenFromUrl(route);
        if (tokenFromUrl && this.shouldExchangeToken(tokenFromUrl, ctx)) {
            return this.completeLogin(tokenFromUrl, state, ctx);
        }

        // do not treat a logged-in user as a bounce; only the redirect round-trip sets the bounce
        if (ctx.userService.isLogged()) {
            if (ssoCheck) {
                return 'not-handled';
            }
            // SDA CUSTOM - a top-level native session (not marked SSO) is legitimate and
            // stays. An embedded one is not trusted: the iframe storage (partitioned for
            // third-party frames) may hold a stale session of another user, so it gets
            // verified against the CRM.
            if (!this.isEmbedded() && !this.isSsoSession()) {
                return 'not-handled';
            }
            // SDA CUSTOM - embedded sessions are verified through the parent page: inside
            // a third-party iframe the CRM cookies are partitioned or blocked, so an
            // in-iframe check against the CRM would always read "inactive" and drop the
            // dashlet session onto the CRM login page.
            if (this.isEmbedded()) {
                return this.verifyEmbeddedSessionViaParent(state, ctx);
            }
            return this.verifyCrmSession(state, ctx);
        }

        // SDA CUSTOM - fetch SSO status up front so the iframe handshake can validate
        // the parent origin against ALLOWED_ORIGINS (returned by /sso/status).
        const status = await this.fetchSsoStatus(ctx);
        const ssoEnabled = !!status?.enabled;

        if (ssoEnabled && this.isEmbedded()) {
            // Embedded (dashlet iframe): try the postMessage handshake BEFORE the
            // anti-bounce check. The bounce marker only guards the top-level redirect
            // to the CRM; embedded storage (partitioned by the browser for third-party
            // frames) can hold a stale marker that would otherwise skip the handshake
            // and land on the login page. The handshake cannot loop: it waits for a
            // single message with its own timeout.
            const allowedOrigins = this.resolveAllowedOrigins(status);
            const tokenFromParent = await this.requestTokenFromParent(allowedOrigins);
            if (tokenFromParent) {
                return this.completeLogin(tokenFromParent, state, ctx);
            }
        }

        // a pending bounce means we already redirected once without getting a token:
        // clear it so future attempts can retry, but do not redirect again on this load (anti-loop)
        if (this.isBouncePending()) {
            this.clearBounce();
            return 'not-handled';
        }

        if (ssoEnabled) {
            this.rememberBounce();
            const returnUrl = encodeURIComponent(state.url);
            // SDA CUSTOM - bounce to the CRM without Referer: SinergiaCRM (SuiteCRM
            // SugarApplication::checkHTTPReferer) replies with its XSRF page whenever the
            // navigation to action=sdaRedirect comes from a foreign host, which is exactly
            // how a plain location.href from SinergiaDA reads on production domains.
            this.startSsoBounceWithoutReferer(`${URL_SERVICES}/sso/redirect?return=${returnUrl}`);
            /* SDA CUSTOM */ return 'redirecting';
        }

        return 'not-handled';
    }

    /**
     * SDA CUSTOM - Opens the given SSO bounce URL without sending Referer.
     *
     * SinergiaCRM (SuiteCRM) blocks with its "Cross Site Request Forgery (XSRF)"
     * page every request to a logged-in action whose Referer points to a foreign
     * host (SugarApplication::checkHTTPReferer). The SDA->CRM bounce triggered
     * with window.location.href carries the SinergiaDA origin as Referer, so on
     * real deployment domains the CRM rejected the flow before minting the
     * token. A programmatic <a rel="noreferrer"> navigation drops the Referer
     * for the whole redirect chain, and SuiteCRM accepts referer-less requests.
     */
    private startSsoBounceWithoutReferer(url: string): void {
        /* SDA CUSTOM */ const anchor = document.createElement('a');
        /* SDA CUSTOM */ anchor.href = url;
        /* SDA CUSTOM */ anchor.rel = 'noreferrer';
        /* SDA CUSTOM */ anchor.style.display = 'none';
        /* SDA CUSTOM */ document.body.appendChild(anchor);
        /* SDA CUSTOM */ anchor.click();
        /* SDA CUSTOM */ document.body.removeChild(anchor);
    }

    /**
     * Asks the CRM (top-level navigation, so its own cookie is used) whether its
     * session is still open for the same user of this SinergiaDA session.
     */
    private async verifyCrmSession(state: RouterStateSnapshot, ctx: IAuthPluginContext): Promise<AuthPluginResult> {
        if (crmSessionChecked) {
            return 'not-handled';
        }
        crmSessionChecked = true;

        const status = await this.fetchSsoStatus(ctx);
        if (!status?.enabled || !status.crmUrl) {
            return 'not-handled';
        }

        const crmUrl = String(status.crmUrl).replace(/\/+$/, '');
        const email = encodeURIComponent(this.currentEmail());
        const returnUrl = encodeURIComponent(state.url.split('?')[0]);
        this.startSsoBounceWithoutReferer(
            `${crmUrl}/index.php?module=Users&action=sdaSilentCheck&user=${email}&return=${returnUrl}`
        );
        return 'redirecting';
    }

    /**
     * SDA CUSTOM - Verifies an embedded (dashlet) session through the parent page.
     *
     * Inside a third-party iframe the CRM cookies are partitioned or blocked, so the
     * in-iframe check (verifyCrmSession) would always read "inactive" and throw the
     * dashlet onto the CRM login page. The parent checks the CRM instead: its cookie
     * is first-party, so the answer reflects the real state of the CRM session.
     *
     * The check also refreshes the session through a fresh token when the CRM user
     * changed or the stored session is not SSO-marked. When the parent does not
     * answer (script not deployed, or older version without the check support) the
     * session is kept: failing open avoids dropping working dashlets.
     */
    private async verifyEmbeddedSessionViaParent(
        state: RouterStateSnapshot,
        ctx: IAuthPluginContext
    ): Promise<AuthPluginResult> {
        if (crmSessionChecked) {
            return 'not-handled';
        }
        crmSessionChecked = true;

        const status = await this.fetchSsoStatus(ctx);
        if (!status?.enabled) {
            return 'not-handled';
        }
        const allowedOrigins = this.resolveAllowedOrigins(status);

        const tokenFromParent = await this.requestTokenFromParent(allowedOrigins);
        if (tokenFromParent) {
            if (this.shouldExchangeToken(tokenFromParent, ctx)) {
                return this.completeLogin(tokenFromParent, state, ctx);
            }
            return 'not-handled';
        }

        const check = await this.requestSessionCheckFromParent(allowedOrigins);
        if (check === 'inactive') {
            ctx.userService.logout();
            return 'redirecting';
        }
        return 'not-handled';
    }

    /**
     * SDA CUSTOM - Asks the parent page whether the CRM session of the current user
     * is still open ({@link PARENT_CHECK_REQUEST_MESSAGE}), with the same origin
     * validation as the token handshake. Resolves 'active' | 'inactive', or null
     * when the parent does not answer or is not an allowed origin.
     */
    private requestSessionCheckFromParent(allowedOrigins: string[]): Promise<'active' | 'inactive' | null> {
        return new Promise((resolve) => {
            let timer: number;

            const onMessage = (event: MessageEvent) => {
                if (allowedOrigins.length > 0 && !allowedOrigins.includes(event.origin)) {
                    return;
                }
                if (event.source !== window.parent) {
                    return;
                }
                const data: any = event?.data;
                if (data && data.type === PARENT_CHECK_RESPONSE_MESSAGE
                    && (data.active === true || data.active === false)) {
                    cleanup();
                    resolve(data.active ? 'active' : 'inactive');
                }
            };

            const cleanup = () => {
                window.clearTimeout(timer);
                window.removeEventListener('message', onMessage);
            };

            timer = window.setTimeout(() => {
                cleanup();
                resolve(null);
            }, PARENT_HANDSHAKE_TIMEOUT_MS);

            window.addEventListener('message', onMessage);
            const requestTargetOrigin = allowedOrigins.length === 1 ? allowedOrigins[0] : '*';
            window.parent.postMessage({
                type: PARENT_CHECK_REQUEST_MESSAGE,
                user: this.currentEmail(),
            }, requestTargetOrigin);
        });
    }

    private isSsoSession(): boolean {
        const token = localStorage.getItem('token');
        if (!token) {
            return false;
        }
        try {
            return (jwtDecode(token) as any)?.sso === true;
        } catch (error) {
            return false;
        }
    }

    private readSsoCheckResult(): 'active' | 'inactive' | null {
        const value = new URLSearchParams(window.location.search).get(SSO_CHECK_PARAM);
        return value === 'active' || value === 'inactive' ? value : null;
    }

    private stripSsoCheckFromUrl(): void {
        const url = new URL(window.location.href);
        url.searchParams.delete(SSO_CHECK_PARAM);
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }

    /**
     * Exchange the token when there is no session, when it was issued for another
     * user, or when the current session of the same user was not opened through SSO
     * (a session created before the SSO marker existed).
     */
    private shouldExchangeToken(token: string, ctx: IAuthPluginContext): boolean {
        if (!ctx.userService.isLogged()) {
            return true;
        }
        try {
            const sub = (jwtDecode(token) as any)?.sub;
            const stored: any = ctx.userService.user;
            return !!sub && (sub !== this.currentEmail() || stored?.sso !== true);
        } catch (error) {
            return false;
        }
    }

    private readTokenFromUrl(route: ActivatedRouteSnapshot): string | null {
        const fromRouter = route?.queryParams?.[SSO_QUERY_PARAM];
        if (typeof fromRouter === 'string' && fromRouter.length > 0) {
            return fromRouter;
        }

        const fromLocation = new URLSearchParams(window.location.search).get(SSO_QUERY_PARAM);
        return fromLocation && fromLocation.length > 0 ? fromLocation : null;
    }

    private isEmbedded(): boolean {
        return typeof window !== 'undefined' && !!window.parent && window.parent !== window;
    }

    private requestTokenFromParent(allowedOrigins: string[]): Promise<string | null> {
        return new Promise((resolve) => {
            let timer: number;

            const onMessage = (event: MessageEvent) => {
                // SDA CUSTOM - only accept tokens delivered by an allowed parent origin.
                if (allowedOrigins.length > 0 && !allowedOrigins.includes(event.origin)) {
                    /* SDA CUSTOM */ return;
                }
                if (event.source !== window.parent) {
                    /* SDA CUSTOM */ return;
                }
                const data: any = event?.data;
                if (data && data.type === PARENT_RESPONSE_MESSAGE
                    && typeof data.token === 'string' && data.token.length > 0) {
                    cleanup();
                    resolve(data.token);
                }
            };

            const cleanup = () => {
                window.clearTimeout(timer);
                window.removeEventListener('message', onMessage);
            };

            timer = window.setTimeout(() => {
                cleanup();
                resolve(null);
            }, PARENT_HANDSHAKE_TIMEOUT_MS);

            window.addEventListener('message', onMessage);
            // SDA CUSTOM - target the allowed parent origin when known; '*' keeps the
            // request working when ALLOWED_ORIGINS is not configured (the request carries
            // no secret, only a "please send token" ping).
            const requestTargetOrigin = allowedOrigins.length === 1 ? allowedOrigins[0] : '*';
            window.parent.postMessage({ type: PARENT_REQUEST_MESSAGE }, requestTargetOrigin);
        });
    }

    private async completeLogin(
        token: string,
        state: RouterStateSnapshot,
        ctx: IAuthPluginContext
    ): Promise<AuthPluginResult> {
        this.stripTokenFromUrl();
        const previousEmail = this.currentEmail();
        const previousRoles = this.currentRoles();
        try {
            const response: any = await lastValueFrom(ctx.http.post(`${URL_SERVICES}/sso/login`, { token }));
            ctx.userService.savingStorage(response.id, response.token, response.user);
            this.clearBounce();

            // A changed user or a changed permission (e.g. the CRM switching the
            // user to read-only) needs a full reload: the side menu and the open
            // pages compute their permissions on load.
            if (previousEmail && (previousEmail !== response?.user?.email
                || previousRoles !== this.rolesOf(response?.user))) {
                window.location.replace(window.location.pathname + window.location.hash);
                return 'authenticated';
            }

            ctx.router.navigate([state.url.split('?')[0]], { queryParams: {} });
            return 'authenticated';
        } catch (error) {
            this.clearBounce();
            return 'not-handled';
        }
    }

    private currentEmail(): string {
        const stored = localStorage.getItem('user');
        return stored ? JSON.parse(stored)?.email || '' : '';
    }

    /** Sorted group ids of the stored session user, to detect permission changes. */
    private currentRoles(): string {
        const stored = localStorage.getItem('user');
        return stored ? this.rolesOf(JSON.parse(stored)) : '';
    }

    private rolesOf(user: any): string {
        return (user?.role || []).map(String).sort().join(',');
    }

    private stripTokenFromUrl(): void {
        const url = new URL(window.location.href);
        if (!url.searchParams.has(SSO_QUERY_PARAM)) {
            return;
        }
        url.searchParams.delete(SSO_QUERY_PARAM);
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }

    private isBouncePending(): boolean {
        const sentAt = Number(window.sessionStorage.getItem(SSO_BOUNCE_KEY));
        return !!sentAt && Date.now() - sentAt < SSO_BOUNCE_TTL_MS;
    }

    private rememberBounce(): void {
        window.sessionStorage.setItem(SSO_BOUNCE_KEY, String(Date.now()));
    }

    private clearBounce(): void {
        window.sessionStorage.removeItem(SSO_BOUNCE_KEY);
    }

    /**
     * SDA CUSTOM - Resolves the list of origins allowed to deliver an SSO token
     * through the iframe handshake. Falls back to the CRM origin derived from
     * `crmUrl` when ALLOWED_ORIGINS is not configured, so existing deployments
     * that embed SDA without configuring ALLOWED_ORIGINS keep working.
     */
    private resolveAllowedOrigins(status: any): string[] {
        const configured: string[] = Array.isArray(status?.allowedOrigins) ? status.allowedOrigins : [];
        if (configured.length > 0) {
            return configured;
        }
        const crmUrl = status?.crmUrl;
        if (typeof crmUrl === 'string' && crmUrl.length > 0) {
            try {
                return [new URL(crmUrl).origin];
            } catch {
                return [];
            }
        }
        return [];
    }

    private async fetchSsoStatus(ctx: IAuthPluginContext): Promise<any | null> {
        try {
            return await lastValueFrom(ctx.http.get(`${URL_SERVICES}/sso/status`));
        } catch (error) {
            return null;
        }
    }
}
