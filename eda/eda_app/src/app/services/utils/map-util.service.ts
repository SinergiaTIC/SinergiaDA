import { LinkedDashboardProps } from './../../module/components/eda-panels/eda-blank-panel/link-dashboards/link-dashboard-props';
import { Injectable, SecurityContext } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import * as L from 'leaflet';
import { Observable } from 'rxjs';
import { ApiService } from '../api/api.service';
import { shareReplay } from 'rxjs/operators';
import { LatLngExpression } from 'leaflet';
import { DomSanitizer } from '@angular/platform-browser';
import { MAP_BASEMAP_PROVIDER } from '@eda/configs/customizable/customizable_merged';

/** Basemap tile source per provider (see issue #615). Esri's World_Light_Gray_Base is the legacy
 * ArcGIS Online service (grey, native up to z16, oversampled to z19) and its ToS may not cover
 * unsubscribed third-party commercial use. OpenStreetMap's standard tiles are colored and native up
 * to z19, but OSM's tile usage policy forbids heavy commercial use / bulk tile caching — fine for an
 * internal dashboard, not for a mass-market deployment (self-hosting tiles is out of scope here). */
const BASEMAP_CONFIG: Record<'esri' | 'osm', { url: string; options: L.TileLayerOptions; mapMaxZoom: number }> = {
  esri: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    options: {
      maxZoom: 19,
      maxNativeZoom: 16,
      attribution: 'Tiles &copy; <a href="https://www.esri.com" target="_blank">Esri</a> &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community',
    },
    mapMaxZoom: 16,
  },
  osm: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
    },
    mapMaxZoom: 19,
  },
};

@Injectable({ providedIn: "root" })
export class MapUtilsService extends ApiService {
  private route = "/global/upload/readGeoJsonFile";
  private mapsObservables$: {} = {};
  private coordinates: Array<Array<number>>  = null;
  public auxCoordinates: Array<Array<number>> = null;
  private zoom: number = null;
  public auxZoom: number = null;
  // Marker layers per map instance: the main map and dialog previews must not
  // share groups, or rendering on one map steals the labels from the other
  private mapMarkerGroups = new WeakMap<L.Map, { layerGroup: L.LayerGroup; labelGroup: L.LayerGroup; spiderGroup: L.LayerGroup; activeSpiderRestore?: () => void }>();

  constructor(protected http: HttpClient, private _sanitizer: DomSanitizer) {
    super(http);
  }
  initShapes(mapID: string): void {
    if (!this.mapsObservables$[mapID]) {
      this.mapsObservables$[mapID] = this.get(`${this.route}/${mapID}`).pipe(
        shareReplay(1)
      );
    }
  }
  getShapes(mapID: string): Observable<any> {
    return this.mapsObservables$[mapID];
  }

  clusterData(map: L.Map, data: Array<any>, pixelRadius: number = 40): Array<any> {
    if (!data || data.length === 0) return data;

    let numIdx = -1;
    for (const d of data) {
      d.forEach((v: any, i: number) => {
        if (typeof v === 'number' && i > 1 && numIdx === -1) numIdx = i;
      });
      if (numIdx > -1) break;
    }

    const assigned = new Set<number>();
    const result: Array<any> = [];

    for (let i = 0; i < data.length; i++) {
      if (assigned.has(i)) continue;
      const lat = parseFloat(data[i][0]);
      const lon = parseFloat(data[i][1]);
      if (isNaN(lat) || isNaN(lon)) { result.push(data[i]); assigned.add(i); continue; }

      const pixelI = map.latLngToContainerPoint([lon, lat] as LatLngExpression);
      const group: Array<any> = [data[i]];
      assigned.add(i);

      for (let j = i + 1; j < data.length; j++) {
        if (assigned.has(j)) continue;
        const lat2 = parseFloat(data[j][0]);
        const lon2 = parseFloat(data[j][1]);
        if (isNaN(lat2) || isNaN(lon2)) continue;
        const pixelJ = map.latLngToContainerPoint([lon2, lat2] as LatLngExpression);
        if (pixelI.distanceTo(pixelJ) <= pixelRadius) { group.push(data[j]); assigned.add(j); }
      }

      if (group.length === 1) {
        result.push(data[i]);
      } else {
        const centLat = group.reduce((s: number, p: any) => s + parseFloat(p[0]), 0) / group.length;
        const centLon = group.reduce((s: number, p: any) => s + parseFloat(p[1]), 0) / group.length;
        const aggregated: any = [...group[0]];
        aggregated[0] = centLat;
        aggregated[1] = centLon;
        if (numIdx > -1) {
          aggregated[numIdx] = group.reduce((s: number, p: any) => s + (p[numIdx] || 0), 0);
        }
        aggregated._clusterCount = group.length;
        // Keep member coordinates (as [lat, lng]) so a double-click can zoom into the cluster
        aggregated._clusterLatLngs = group.map((p: any) => [parseFloat(p[1]), parseFloat(p[0])]);
        // Keep the full member rows so a cluster that cannot be separated can be spiderfied
        aggregated._clusterMembers = group;
        result.push(aggregated);
      }
    }
    return result;
  }

  makeMarkers = (
    map: L.Map,
    data: Array<any>,
    labels: Array<any>,
    linkedDashboardProps: LinkedDashboardProps,
    mapActualConfig: any[],
  ): void => {
    // It may or may not have a category, so the dataset is longitude, latitude, [category], value.
    // Therefore, numericValue is used as a relative value.
    // We take the first numeric value found after lat/lng as the radius.
    let numericValue: number;

    let groups = this.mapMarkerGroups.get(map);
    if (!groups) {
      groups = { layerGroup: L.layerGroup([]), labelGroup: L.layerGroup([]), spiderGroup: L.layerGroup([]) };
      this.mapMarkerGroups.set(map, groups);
    }
    const { layerGroup, labelGroup, spiderGroup } = groups;
    layerGroup.clearLayers();
    labelGroup.clearLayers();
    spiderGroup.clearLayers();

    // Find the numeric field and its min/max values to scale size and color
    for (const d of data) {
      let n = 0;
      d.forEach((label: any) => {
        if (typeof label === "number" && n > 1) {
          return (numericValue = n);
        }
        n++;
      });
    }
    let minValue = Infinity;
    let maxValue = -Infinity;
    for (const d of data) {
      const value = d[numericValue];
      if (typeof value === "number") {
        if (value < minValue) minValue = value;
        if (value > maxValue) maxValue = value;
      }
    }
    if (!isFinite(minValue)) {
      minValue = 0;
      maxValue = 0;
    }

    // Clusters use the full configured gradient scaled by member count instead
    // of their aggregated value, so larger clusters take the final color
    const clusterGradientColors = [mapActualConfig['colors']?.[0], mapActualConfig['colors']?.[1]];
    // Scale the cluster gradient by the counts visible on the map, so off-screen
    // clusters do not compress the visible difference; fall back to all of them
    const viewBounds = map.getBounds();
    let minClusterCount = Infinity;
    let maxClusterCount = -Infinity;
    for (const d of data) {
      if (d._clusterCount && viewBounds.contains(L.latLng(parseFloat(d[1]), parseFloat(d[0])))) {
        if (d._clusterCount < minClusterCount) minClusterCount = d._clusterCount;
        if (d._clusterCount > maxClusterCount) maxClusterCount = d._clusterCount;
      }
    }
    if (!isFinite(minClusterCount)) {
      for (const d of data) {
        if (d._clusterCount) {
          if (d._clusterCount < minClusterCount) minClusterCount = d._clusterCount;
          if (d._clusterCount > maxClusterCount) maxClusterCount = d._clusterCount;
        }
      }
    }
    if (!isFinite(minClusterCount)) {
      minClusterCount = 0;
      maxClusterCount = 0;
    }

    // At max zoom a cluster can never be separated by zooming
    const spiderfyAtMaxZoom = map.getZoom() >= map.getMaxZoom();

    for (const d of data) {
      // Circle configuration
      const radius =
        typeof d[numericValue] === "number"
          ? MapUtilsService.scaledRadius(d[numericValue], maxValue)
          : 20;
      let color: string;
      if (mapActualConfig['logarithmicScale']) {
        color = this.getLogColor(d[numericValue], minValue, maxValue, mapActualConfig['colors']);
      } else {
        color = this.getColor(d[numericValue], minValue, maxValue, mapActualConfig["colors"]);
      }
      const fillColor = d._clusterCount
        ? mapActualConfig['logarithmicScale']
          ? this.getLogColor(d._clusterCount, minClusterCount, maxClusterCount, clusterGradientColors)
          : this.getColor(d._clusterCount, minClusterCount, maxClusterCount, clusterGradientColors)
        : color;
      const lat = parseFloat(d[0]); // / 1000000 / 2;
      const lon = parseFloat(d[1]); // / 10000;
      const markerRadius = d._clusterCount ? Math.min(radius * 1.4, 35) : radius;
      const properties = {
        weight: 1,
        radius: markerRadius,
        color: d._clusterCount ? "white" : "black",
        // Dashed border distinguishes clustered points from individual ones
        dashArray: d._clusterCount ? "4 3" : undefined,
        fillColor: fillColor,
        fillOpacity: 0.8,
        // Individual points get the hover raise CSS (smooth transition)
        className: d._clusterCount ? undefined : "map-point",
        // Avoid the map's native double-click zoom firing alongside the cluster zoom-in
        bubblingMouseEvents: false,
      };
      if (lat && lon) {
        if (d._clusterCount && spiderfyAtMaxZoom) {
          // No cluster marker at max zoom: show its individual points fanned out
          this.spiderfyMembers(
            map, null, null, d, labels, linkedDashboardProps, mapActualConfig, numericValue, minValue, maxValue
          );
          continue;
        }
        const circle = L.circleMarker(
          [lon, lat] as LatLngExpression,
          properties
        );
        const popupOptions: any = { className: "custom", autoPan: false };
        if (!d._clusterCount) {
          popupOptions.offset = this.getPopupOffset(markerRadius);
        } else {
          // Cluster markers do not scale on hover, only their stroke counts
          popupOptions.offset = this.getPopupOffset(markerRadius, 1, 1);
        }
        circle.bindPopup(this.makePopup(d, labels), popupOptions);
        this.bindHoverPopup(circle);
        if (!d._clusterCount) this.bindHoverLift(circle);
        let clickTimer: any = null;
        let clusterLabel: L.Marker = null;
        circle.on("click", () => {
          // Delay the linked dashboard so a double-click (cluster zoom) does not open it twice
          clearTimeout(clickTimer);
          clickTimer = setTimeout(() => {
            this.linkDashboard(d[2], linkedDashboardProps);
          }, 250);
        });
        circle.on("dblclick", () => {
          // Double-click on a cluster zooms to its member points; the zoomend
          // handler re-clusters so the individual points show up. Padding must
          // exceed the largest marker radius (35px) so whole points stay inside.
          clearTimeout(clickTimer);
          if (d._clusterLatLngs?.length) {
            const bounds = L.latLngBounds(d._clusterLatLngs);
            // Identical coordinates (zero-area bounds) or no zoom left: zooming
            // can never separate the members, so fan them out instead
            if (bounds.getNorthEast().equals(bounds.getSouthWest()) || map.getZoom() >= map.getMaxZoom()) {
              this.spiderfyMembers(
                map, circle, clusterLabel, d, labels, linkedDashboardProps, mapActualConfig, numericValue, minValue, maxValue
              );
              return;
            }
            map.fitBounds(bounds, { padding: [50, 50] });
            // fitBounds may settle off-target if the container size changed during
            // the animation; once settled, refit if any member point is outside
            let verified = false;
            const ensureMemberPointsVisible = () => {
              if (verified) return;
              verified = true;
              map.off("zoomend", ensureMemberPointsVisible);
              map.off("moveend", ensureMemberPointsVisible);
              const size = map.getSize();
              const allInside = d._clusterLatLngs.every((latLng: any) => {
                const point = map.latLngToContainerPoint(latLng);
                return point.x >= 50 && point.y >= 50 && point.x <= size.x - 50 && point.y <= size.y - 50;
              });
              if (!allInside) {
                map.fitBounds(bounds, { padding: [50, 50] });
              }
            };
            map.once("zoomend", ensureMemberPointsVisible);
            map.once("moveend", ensureMemberPointsVisible);
            setTimeout(() => map.off("zoomend", ensureMemberPointsVisible), 2000);
            setTimeout(() => map.off("moveend", ensureMemberPointsVisible), 2000);
          }
        });
        if (d._clusterCount) {
          const icon = L.divIcon({
            className: '',
            html: `<span style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#fff;font-weight:bold;font-size:10px;pointer-events:none;background:rgba(0,0,0,.85);border:1px solid rgba(255,255,255,.7);border-radius:9px;padding:1px 6px;white-space:nowrap">${d._clusterCount}</span>`,
            iconSize: [0, 0],
          });
          clusterLabel = L.marker([lon, lat] as LatLngExpression, { icon, interactive: false });
          labelGroup.addLayer(clusterLabel);
        } else {
          // Overlay text on the point: initials when the first displayed field is text, its
          // compact value otherwise; only when the circle is large enough to read it
          const overlay = this.getPointLabel(d[2]);
          if (overlay && radius >= 12) {
            const icon = L.divIcon({
              className: '',
              html: `<span style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:${this.getContrastColor(color)};font-weight:bold;font-size:9px;pointer-events:none;text-shadow:0 0 2px rgba(255,255,255,.5)">${overlay}</span>`,
              iconSize: [0, 0],
            });
            labelGroup.addLayer(L.marker([lon, lat] as LatLngExpression, { icon, interactive: false }));
          }
        }
        layerGroup.addLayer(circle);
      }
    }
    layerGroup.addTo(map);
    labelGroup.addTo(map);
  };

  // Open the popup on hover and keep it open while the pointer is over it or
  // travelling from the point to it, so embedded links stay clickable. The
  // popup is wider than the point, so the pointer can cross empty map area
  // between both: a short grace delay avoids closing on the way.
  private bindHoverPopup = (circle: L.CircleMarker): void => {
    const CLOSE_DELAY = 250;
    let closeTimer: any = null;

    const cancelClose = () => {
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
    };
    const scheduleClose = () => {
      cancelClose();
      closeTimer = setTimeout(() => {
        closeTimer = null;
        circle.closePopup();
      }, CLOSE_DELAY);
    };
    const bindPopupListeners = () => {
      const popupEl = circle.getPopup()?.getElement();
      if (!popupEl || popupEl.dataset.hoverBound) return;
      popupEl.dataset.hoverBound = "1";
      // Invisible bridge covering the gap between the popup bottom and the point
      // top: the pointer crosses it while travelling to the popup, so no
      // mouseleave happens on the way and slow movements do not close it
      const bridge = document.createElement("div");
      bridge.className = "popup-hover-bridge";
      popupEl.appendChild(bridge);
      // Entering the popup cancels a pending close while travelling to it
      popupEl.addEventListener("mouseenter", cancelClose);
      popupEl.addEventListener("mouseleave", (ev: MouseEvent) => {
        const markerEl = circle.getElement();
        const entered = ev.relatedTarget as Node | null;
        if (markerEl && entered && markerEl.contains(entered)) return;
        scheduleClose();
      });
    };

    circle.on("mouseover", () => {
      cancelClose();
      circle.openPopup();
      bindPopupListeners();
    });
    circle.on("mouseout", (e: L.LeafletMouseEvent) => {
      const popupEl = circle.getPopup()?.getElement();
      const entered = e.originalEvent?.relatedTarget as Node | null;
      if (popupEl && entered && popupEl.contains(entered)) return;
      scheduleClose();
    });
  };

  // Raise an individual point on hover: white ring, fully opaque fill, slight
  // growth (CSS class) and a drop shadow
  private bindHoverLift = (circle: L.CircleMarker): void => {
    const base = {
      weight: circle.options.weight,
      color: circle.options.color,
      fillOpacity: circle.options.fillOpacity,
    };
    const highlight = () => {
      circle.setStyle({ weight: 2.5, color: "#ffffff", fillOpacity: 1 });
      circle.getElement()?.classList.add("map-point-lift");
    };
    const reset = () => {
      circle.setStyle(base);
      circle.getElement()?.classList.remove("map-point-lift");
    };
    circle.on("mouseover", highlight);
    circle.on("mouseout", (e: L.LeafletMouseEvent) => {
      // Keep the highlight while the pointer moves onto the popup to read it;
      // if the popup is still open during the grace delay it is reset by the
      // popup "remove" handler below when the popup finally closes
      const popupEl = circle.getPopup()?.getElement();
      const entered = e.originalEvent?.relatedTarget as Node | null;
      if (popupEl && entered && popupEl.contains(entered)) return;
      if (!circle.isPopupOpen()) reset();
    });
    // Catch-all: the popup can also close while the pointer never re-enters
    // the point (e.g. leaving the popup straight to an empty map area)
    circle.getPopup()?.on("remove", reset);
  };

  // Matches .map-point-lift in style.css: the hovered point is scaled 10% and
  // its stroke grows to 2.5px
  private static readonly HOVER_SCALE = 1.1;
  private static readonly HOVER_STROKE_WIDTH = 2.5;

  // Leaflet leaves a fixed gap between the popup anchor point and the popup
  // bottom; subtracting the (hovered) outer radius from it lifts the popup so
  // the tip ends just above the point's top border and the point stays visible
  private getPopupOffset = (
    radius: number,
    scale: number = MapUtilsService.HOVER_SCALE,
    strokeWidth: number = MapUtilsService.HOVER_STROKE_WIDTH
  ): [number, number] => {
    return [0, 8 - (radius + strokeWidth / 2) * scale];
  };

  // Fan out the members of a cluster that zoom cannot separate (identical
  // coordinates or already at max zoom) around its location, as
  // Leaflet.markercluster does when spiderfying at max zoom, so every member
  // can be inspected on its own
  private spiderfyMembers = (
    map: L.Map,
    circle: L.CircleMarker | null,
    clusterLabel: L.Marker | null,
    cluster: any,
    labels: Array<any>,
    linkedDashboardProps: LinkedDashboardProps,
    mapActualConfig: any,
    numericValue: number,
    minValue: number,
    maxValue: number,
  ): void => {
    const groups = this.mapMarkerGroups.get(map);
    const members: Array<any> = cluster._clusterMembers || [];
    if (!groups || members.length === 0) return;
    // Manual expansion replaces any previous one; the automatic one (no cluster
    // marker) accumulates every cluster of the current render. Restore whichever
    // cluster was manually spiderfied before, or its circle/label would stay
    // hidden forever: spiderGroup is shared, so clearing it to draw this one
    // would wipe its rings without ever bringing its own circle back.
    if (circle) {
      groups.activeSpiderRestore?.();
      groups.spiderGroup.clearLayers();
    }

    const centerLatLng = L.latLng(parseFloat(cluster[1]), parseFloat(cluster[0]));
    const center = map.latLngToContainerPoint(centerLatLng);

    // Members render exactly like individual points: same radius rule and color by value
    const memberRadius = (member: any) =>
      typeof member[numericValue] === "number"
        ? MapUtilsService.scaledRadius(member[numericValue], maxValue)
        : 20;
    const memberColor = (member: any) => {
      const value = member[numericValue];
      return mapActualConfig['logarithmicScale']
        ? this.getLogColor(value, minValue, maxValue, mapActualConfig['colors'])
        : this.getColor(value, minValue, maxValue, mapActualConfig['colors']);
    };

    // Ring spacing follows the largest member marker so they never overlap, and
    // the first ring leaves a visible leg segment (~40px) outside each marker
    const maxMemberRadius = members.reduce((m: number, p: any) => Math.max(m, memberRadius(p)), 0);
    const spacing = Math.max(24, maxMemberRadius * 2 + 4);
    const ringDistance = (ring: number) => maxMemberRadius + 40 + ring * spacing;
    const ringCapacity = (ring: number) =>
      Math.max(6, Math.floor((2 * Math.PI * ringDistance(ring)) / spacing));

    let ring = 0;
    let capacity = ringCapacity(ring);
    let indexInRing = 0;
    // Placement is computed first so every leg can be added before every
    // marker: legs added after a circle would be drawn over it
    const placed: Array<{ member: any; memberLatLng: L.LatLng; legStart: L.LatLng; radius: number; color: string }> = [];
    for (const member of members) {
      if (indexInRing >= capacity) {
        ring++;
        capacity = ringCapacity(ring);
        indexInRing = 0;
      }
      const angle = (indexInRing / capacity) * 2 * Math.PI - Math.PI / 2;
      const offset = L.point(Math.cos(angle) * ringDistance(ring), Math.sin(angle) * ringDistance(ring));
      const memberLatLng = map.containerPointToLatLng(center.add(offset));
      indexInRing++;

      const radius = memberRadius(member);
      const color = memberColor(member);

      // The leg starts at the member marker's edge and converges on the
      // (hidden) cluster center
      const legStart = map.containerPointToLatLng(
        center.add(offset.multiplyBy(1 - radius / ringDistance(ring)))
      );
      placed.push({ member, memberLatLng, legStart, radius, color });
    }

    // All legs first, in their own pane below the circles, so a line never
    // renders over a member marker (several clusters can be fanned out in the
    // same render at max zoom, and DOM order alone would not suffice)
    if (!map.getPane('spiderLegs')) {
      map.createPane('spiderLegs');
      map.getPane('spiderLegs').style.zIndex = '399'; // below overlayPane (400)
    }
    for (const p of placed) {
      groups.spiderGroup.addLayer(
        L.polyline([p.legStart, centerLatLng], {
          pane: 'spiderLegs',
          color: "#999", weight: 2, opacity: 0.9, interactive: false,
        })
      );
    }

    // Then the member markers, on top of the legs
    for (const p of placed) {
      const spider = L.circleMarker(p.memberLatLng, {
        weight: 1,
        radius: p.radius,
        color: "black",
        fillColor: p.color,
        fillOpacity: 0.8,
        // Same hover raise CSS as individual points (smooth, centered transition)
        className: "map-point",
        bubblingMouseEvents: false,
      });
      spider.bindPopup(this.makePopup(p.member, labels), {
        className: "custom",
        autoPan: false,
        // Anchor the tooltip above the point's top edge so it never covers the point
        offset: this.getPopupOffset(p.radius),
      });
      this.bindHoverPopup(spider);
      this.bindHoverLift(spider);
      spider.on("click", () => this.linkDashboard(p.member[2], linkedDashboardProps));
      groups.spiderGroup.addLayer(spider);

      // Same overlay text as individual points (initials or compact value)
      const overlay = this.getPointLabel(p.member[2]);
      if (overlay && p.radius >= 12) {
        const icon = L.divIcon({
          className: '',
          html: `<span style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:${this.getContrastColor(p.color)};font-weight:bold;font-size:9px;pointer-events:none;text-shadow:0 0 2px rgba(255,255,255,.5)">${overlay}</span>`,
          iconSize: [0, 0],
        });
        groups.spiderGroup.addLayer(L.marker(p.memberLatLng, { icon, interactive: false }));
      }
    }
    groups.spiderGroup.addTo(map);
    if (!circle) return;

    // The cluster marker (and its count badge) is hidden while its members are fanned out
    circle.closePopup();
    groups.layerGroup.removeLayer(circle);
    if (clusterLabel) groups.labelGroup.removeLayer(clusterLabel);

    const restore = () => {
      groups.layerGroup.addLayer(circle);
      if (clusterLabel) groups.labelGroup.addLayer(clusterLabel);
      groups.activeSpiderRestore = undefined;
    };
    groups.activeSpiderRestore = restore;

    // Any pan or zoom brings the members back to the cluster's real position
    map.once("movestart zoomstart", () => {
      groups.spiderGroup.clearLayers();
      restore();
    });
  };

  private linkDashboard = (value, linkedDashboard: LinkedDashboardProps) => {    if (linkedDashboard) {
      const props = linkedDashboard;
      const url =
        window.location.href.substr(
          0,
          window.location.href.indexOf("/dashboard")
        ) +
        `/dashboard/${props.dashboardID}?${props.table}.${props.col}=${value}`;
      window.open(url, "_blank");
    }
  };

  // First letter of up to two words of the value, uppercase ("" for non-string values)
  private getInitials = (value: any): string => {
    if (typeof value !== "string") return "";
    return value
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w.charAt(0))
      .join("")
      .toUpperCase();
  };

  // Overlay label for a point: initials when the value is text, its compact value otherwise
  private getPointLabel = (value: any): string => {
    if (typeof value === "string") return this.getInitials(value);
    if (typeof value === "number") return this.formatCompactValue(value);
    return "";
  };

  // Compact number for the point overlay (e.g. 1,2k / 3,4M), same decimal style as the GeoJSON popup
  private formatCompactValue = (value: number): string => {
    if (Math.abs(value) >= 1e9) return (value / 1e9).toLocaleString("de-DE", { maximumFractionDigits: 1 }) + "B";
    if (Math.abs(value) >= 1e6) return (value / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1 }) + "M";
    if (Math.abs(value) >= 1e3) return (value / 1e3).toLocaleString("de-DE", { maximumFractionDigits: 1 }) + "k";
    return value.toLocaleString("de-DE", { maximumFractionDigits: 2 });
  };

  // Pick black or white text for maximum contrast against a hex background color
  private getContrastColor = (hex: string): string => {
    if (typeof hex !== "string" || !hex.startsWith("#") || hex.length < 7) return "#fff";
    const { r, g, b } = this.hexToRgb(hex);
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    return luminance > 150 ? "#000" : "#fff";
  };

  private makePopup = (data: any, labels: Array<string>): string => {
    const me = this;
    let div = "";
    if (data._clusterCount) {
      // Clustered points show only the count: their fields come from different records
      return (
        `<div><strong>${data._clusterCount} ${$localize`:@@mapClusteredPoints:puntos agrupados`}</strong></div>` +
        `<div class="popup-hint">${$localize`:@@mapClusterDoubleClick:Doble clic para expandir`}</div>`
      );
    }
    // Show every field beyond the coordinates, not just the first two
    for (let i = 2; i < labels.length; i++) {
      if (data[i] !== undefined && data[i] !== null) {
        const label = labels[i] !== undefined ? labels[i] : `Field ${i-1}`;
        div += `<div> ${me._sanitizer.sanitize(
          SecurityContext.HTML,
          label
        )} :  <strong>${data[i]}</strong> </div>`;
      }
    }
    return `` + div;
  };
  // This function is to prevent crashes caused by null values row[labelIndex].toUpperCase().replace(/\s/g, '')
  private labelProcessingHelper(val: any) {
    let res = "";
    try {
      res = val.toUpperCase().replace(/\s/g, "");
    } catch (e) {
      console.log(
        "Error processing value... probably a null. Try to avoid them..."
      );
      console.log(e);
      res = "";
    }
    return res;
  }

  public makeGeoJsonPopup = (
    layer_id: string,
    data: Array<number>,
    labels: Array<string>,
    labelIndex: number,
    totalSum: number
  ): string => {
    const me = this;
    let row = data.filter(
      (row) =>
        row[labelIndex] !== null &&
        this.labelProcessingHelper(row[labelIndex]) ===
          this.labelProcessingHelper(layer_id)
    )[0];
    let div = "";
    for (let i = 0; i < labels.length; i++) {
      if (row !== undefined) {
        let value =
          typeof row[i] === "number"
            ? `${parseFloat(row[i]).toLocaleString("de-DE", {
                maximumFractionDigits: 6,
              })} ( ${((parseFloat(row[i]) / totalSum) * 100).toFixed(2)}% )`
            : row[i];
        div += `<div> ${me._sanitizer.sanitize(
          SecurityContext.HTML,
          labels[i]
        )} :  <strong>${value}</strong> </div>`;
      } else {
        div = `<div> No data </div>`;
      }
    }
    return `` + div;
  };

  /** Color for a value, interpolated between colors[0] (min value) and colors[1] (max value) */
  public getColor = (value: number, min: number, max: number, colors: string[]) => {
    return this.getValueColor(value, min, max, colors, false);
  };

  /** Same as getColor, but the value is scaled logarithmically */
  public getLogColor = (value: number, min: number, max: number, colors: string[]) => {
    return this.getValueColor(value, min, max, colors, true);
  };

  private getValueColor(value: number, min: number, max: number, colors: string[], logarithmic: boolean) {
    const t = this.normalizeValue(value, min, max, logarithmic);
    // Alternative: colors may be undefined for panels created before color settings existed
    const from = this.hexToRgb(colors[0] ?? "#000000");
    const to = this.hexToRgb(colors[1] ?? "#ffffff");
    const r = Math.round(from.r + (to.r - from.r) * t);
    const g = Math.round(from.g + (to.g - from.g) * t);
    const b = Math.round(from.b + (to.b - from.b) * t);
    return this.rgbToHex(r, g, b);
  }

  private normalizeValue(value: number, min: number, max: number, logarithmic: boolean) {
    if (typeof value !== "number") return 0;
    if (max === min) return 0.5;
    // Logarithmic scale needs positive values; falls back to linear normalization otherwise
    if (logarithmic && min > 0) {
      const lo = Math.log10(min);
      const hi = Math.log10(max);
      return Math.min(1, Math.max(0, (Math.log10(Math.max(value, min)) - lo) / (hi - lo)));
    }
    return Math.min(1, Math.max(0, (value - min) / (max - min)));
  }

  // Conversion functions
  private hexToRgb(hex: string) {
    const bigint = parseInt(hex.slice(1), 16);
    return {
      r: (bigint >> 16) & 255,
      g: (bigint >> 8) & 255,
      b: bigint & 255,
    };
  }

  private rgbToHex(r: number, g: number, b: number) {
    return "#" + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }

  static scaledRadius = (val: number, maxVal: number): number => {
    return 20 * (val / maxVal) + 5;
  };

  /** Basemap tile layer shared by eda-map and eda-geoJsonMap, picked via MAP_BASEMAP_PROVIDER (see issue #615) */
  public getBaseLayer(): L.TileLayer {
    const config = BASEMAP_CONFIG[MAP_BASEMAP_PROVIDER] ?? BASEMAP_CONFIG.esri;
    return L.tileLayer(config.url, config.options);
  }

  /** Max zoom the map itself should allow for the active basemap provider (see issue #615) */
  public getBasemapMaxZoom(): number {
    return (BASEMAP_CONFIG[MAP_BASEMAP_PROVIDER] ?? BASEMAP_CONFIG.esri).mapMaxZoom;
  }

  public setCoordinates(coordinates: Array<Array<number>>): void {
    this.coordinates = coordinates;
  }
  public getCoordinates(): Array<Array<number>>{
    return this.coordinates;
  }
  public setZoom(zoom: number): void {
    this.zoom = zoom;
  }
  public getZoom(): number | null {
    return this.zoom;
  }
  public mapEditOpen(): void {
    this.auxCoordinates = this.coordinates;
    this.auxZoom = this.zoom;
  }
  public mapEditClose(): void {
    this.auxCoordinates = null;
  }
  cancelChartProps() {
    this.coordinates = this.auxCoordinates; 
    this.zoom = this.auxZoom; 
  }
}