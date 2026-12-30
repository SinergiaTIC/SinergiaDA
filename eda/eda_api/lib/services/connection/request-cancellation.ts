export class QueryCancelledError extends Error {
    constructor() {
        super('Query cancelled by client disconnect');
        this.name = 'QueryCancelledError';
    }
}

export function isQueryCancelledError(err: any): boolean {
    return err instanceof QueryCancelledError || err?.name === 'QueryCancelledError';
}

export interface RequestCancellation {
    signal: AbortSignal;
    isCancelled(): boolean;
    cleanup(): void;
}

// A response 'close' event only counts as a cancellation when the response was
// not finished normally; a finished response also emits 'close'.
export function createRequestCancellation(req: any, res: any): RequestCancellation {
    const controller = new AbortController();
    const onResponseClose = () => {
        if (!res?.writableEnded) controller.abort();
    };
    const onRequestAborted = () => controller.abort();

    res?.once?.('close', onResponseClose);
    req?.once?.('aborted', onRequestAborted);

    return {
        signal: controller.signal,
        isCancelled: () => controller.signal.aborted,
        cleanup: () => {
            res?.removeListener?.('close', onResponseClose);
            req?.removeListener?.('aborted', onRequestAborted);
        }
    };
}
