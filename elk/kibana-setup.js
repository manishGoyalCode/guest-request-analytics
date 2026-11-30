// Generates Kibana saved objects (data view, Lens charts, map, saved search, dashboard)
// for the `request-dumps` index and imports them.   node elk/kibana-setup.js
const KIBANA = process.env.KIBANA || "http://127.0.0.1:5601";
const DV = "request-dumps-dv";
const L = "L1";
const objs = [];

objs.push({
  type: "index-pattern", id: DV,
  attributes: { title: "request-dumps", name: "Request dumps (guest traffic)", timeFieldName: "receivedAt" },
  references: [],
});

// ---- Lens column helpers ----
const count = { label: "Requests", dataType: "number", operationType: "count", sourceField: "___records___", isBucketed: false, scale: "ratio", params: { emptyAsNull: false } };
const unique = (field, label) => ({ label, dataType: "number", operationType: "unique_count", sourceField: field, isBucketed: false, scale: "ratio", params: { emptyAsNull: false } });
const terms = (field, label, size = 10, orderCol = "cnt") => ({
  label, dataType: "string", operationType: "terms", sourceField: field, isBucketed: true, scale: "ordinal",
  params: { size, orderBy: { type: "column", columnId: orderCol }, orderDirection: "desc", otherBucket: true, missingBucket: false, parentFormat: { id: "terms" } },
});
const dateHist = { label: "Time", dataType: "date", operationType: "date_histogram", sourceField: "receivedAt", isBucketed: true, scale: "interval", params: { interval: "auto", includeEmptyRows: true, dropPartials: false } };

function lens(id, title, visualizationType, columns, visualization) {
  objs.push({
    type: "lens", id: `rd-${id}`,
    attributes: {
      title, visualizationType,
      state: {
        datasourceStates: { formBased: { layers: { [L]: { columnOrder: Object.keys(columns), columns, incompleteColumns: {} } } } },
        visualization, query: { query: "", language: "kuery" }, filters: [],
      },
    },
    references: [{ type: "index-pattern", id: DV, name: `indexpattern-datasource-layer-${L}` }],
  });
  return `rd-${id}`;
}
const metric = (id, title, col) => lens(id, title, "lnsMetric", { cnt: col }, { layerId: L, layerType: "data", metricAccessor: "cnt" });
const donut = (id, title, field, label) => lens(id, title, "lnsPie", { g: terms(field, label, 8), cnt: count },
  { shape: "donut", layers: [{ layerId: L, layerType: "data", primaryGroups: ["g"], metrics: ["cnt"], numberDisplay: "percent", categoryDisplay: "default", legendDisplay: "default", nestedLegend: false }] });
const hbar = (id, title, field, label, size = 10) => lens(id, title, "lnsXY", { x: terms(field, label, size), cnt: count },
  { preferredSeriesType: "bar_horizontal", legend: { isVisible: false, position: "right" }, valueLabels: "show",
    layers: [{ layerId: L, layerType: "data", seriesType: "bar_horizontal", xAccessor: "x", accessors: ["cnt"] }] });

// ---- Visualizations ----
const P = {}; // panel ids
P.total = metric("total", "Total requests", count);
P.ips = metric("ips", "Unique IPs", unique("network.clientIp", "Unique IPs"));
P.countries = metric("countries", "Countries", unique("geoip.country_name", "Countries"));
P.cities = metric("cities", "Cities", unique("geoip.city_name", "Cities"));

P.overTime = lens("over-time", "Requests over time by browser", "lnsXY",
  { x: dateHist, s: terms("user_agent.name", "Browser", 6), cnt: count },
  { preferredSeriesType: "bar_stacked", legend: { isVisible: true, position: "right" }, valueLabels: "hide",
    layers: [{ layerId: L, layerType: "data", seriesType: "bar_stacked", xAccessor: "x", splitAccessor: "s", accessors: ["cnt"] }] });

P.country = hbar("country", "Top countries", "geoip.country_name", "Country", 12);
P.city = hbar("city", "Top cities", "geoip.city_name", "City", 10);
P.browser = donut("browser", "Browser", "user_agent.name", "Browser");
P.os = donut("os", "Operating system", "user_agent.os.name", "OS");
P.device = donut("device", "Device", "user_agent.device.name", "Device");
P.lang = hbar("lang", "Primary language (Accept-Language)", "browser.primaryLanguage", "Language");
P.tz = hbar("tz", "Timezone (browser JS)", "client.timezone", "Timezone");
P.referer = hbar("referer", "Referer", "fetchMetadata.referer", "Referer");
P.screen = hbar("screen", "Screen resolution", "client.screenResolution", "Resolution");
P.asn = hbar("asn", "Network / ISP (ASN)", "asn.organization_name", "ASN org");
P.dark = donut("dark", "Prefers dark mode", "client.prefersDark", "Dark mode");

P.table = lens("ip-table", "Top client IPs", "lnsDatatable",
  { ip: terms("network.clientIp", "Client IP", 20), co: terms("geoip.country_name", "Country", 1), ci: terms("geoip.city_name", "City", 1), as: terms("asn.organization_name", "ISP", 1), cnt: count },
  { layerId: L, layerType: "data", columns: ["ip", "co", "ci", "as", "cnt"].map((columnId) => ({ columnId })) });

// ---- Map (clusters of geoip.location) ----
objs.push({
  type: "map", id: "rd-map",
  attributes: {
    title: "Request locations",
    mapStateJSON: JSON.stringify({ zoom: 1.2, center: { lon: 20, lat: 20 }, query: { query: "", language: "kuery" }, filters: [], settings: { autoFitToDataBounds: false } }),
    layerListJSON: JSON.stringify([
      { id: "basemap", label: null, sourceDescriptor: { type: "EMS_TMS", isAutoSelect: true, lightModeDefault: "road_map_desaturated" }, visible: true, style: { type: "EMS_VECTOR_TILE" }, type: "EMS_VECTOR_TILE", alpha: 1 },
      {
        id: "requests", label: "Requests", type: "GEOJSON_VECTOR", visible: true, alpha: 0.85,
        sourceDescriptor: { type: "ES_GEO_GRID", id: "requests-src", indexPatternRefName: "layer_1_source_index_pattern", geoField: "geoip.location", requestType: "point", resolution: "COARSE", metrics: [{ type: "count" }], applyGlobalQuery: true, applyGlobalTime: true },
        style: { type: "VECTOR", properties: {
          fillColor: { type: "DYNAMIC", options: { color: "Blues", field: { name: "doc_count", origin: "source" }, fieldMetaOptions: { isEnabled: true, sigma: 3 } } },
          lineColor: { type: "STATIC", options: { color: "#FFFFFF" } }, lineWidth: { type: "STATIC", options: { size: 1 } },
          iconSize: { type: "DYNAMIC", options: { minSize: 8, maxSize: 32, field: { name: "doc_count", origin: "source" }, fieldMetaOptions: { isEnabled: true, sigma: 3 } } },
          labelText: { type: "DYNAMIC", options: { field: { name: "doc_count", origin: "source" } } },
        }, isTimeAware: true },
      },
    ]),
    uiStateJSON: JSON.stringify({ isLayerTOCOpen: false, openTOCDetails: [] }),
  },
  references: [{ name: "layer_1_source_index_pattern", type: "index-pattern", id: DV }],
});
P.map = "rd-map";

// ---- Saved search (raw docs in Discover) ----
objs.push({
  type: "search", id: "rd-search",
  attributes: {
    title: "Raw request dumps",
    columns: ["network.clientIp", "geoip.country_name", "geoip.city_name", "user_agent.name", "user_agent.os.name", "browser.primaryLanguage", "client.timezone", "request.rawUrl", "fetchMetadata.referer"],
    sort: [["receivedAt", "desc"]],
    kibanaSavedObjectMeta: { searchSourceJSON: JSON.stringify({ query: { query: "", language: "kuery" }, filter: [], indexRefName: "kibanaSavedObjectMeta.searchSourceJSON.index" }) },
  },
  references: [{ name: "kibanaSavedObjectMeta.searchSourceJSON.index", type: "index-pattern", id: DV }],
});

// ---- Dashboard layout (48-col grid) ----
const layout = [
  ["total", 0, 0, 12, 6], ["ips", 12, 0, 12, 6], ["countries", 24, 0, 12, 6], ["cities", 36, 0, 12, 6],
  ["map", 0, 6, 28, 16], ["overTime", 28, 6, 20, 16],
  ["country", 0, 22, 16, 13], ["browser", 16, 22, 16, 13], ["os", 32, 22, 16, 13],
  ["device", 0, 35, 12, 12], ["lang", 12, 35, 12, 12], ["tz", 24, 35, 12, 12], ["dark", 36, 35, 12, 12],
  ["city", 0, 47, 16, 12], ["asn", 16, 47, 16, 12], ["screen", 32, 47, 16, 12],
  ["table", 0, 59, 24, 15], ["referer", 24, 59, 24, 15],
  ["search", 0, 74, 48, 16],
];
const typeOf = (k) => (k === "map" ? "map" : k === "search" ? "search" : "lens");
const idOf = (k) => (k === "search" ? "rd-search" : P[k]);
objs.push({
  type: "dashboard", id: "rd-dashboard",
  attributes: {
    title: "Guest request data",
    description: "What a server sees from an anonymous browser request: IP, GeoIP, User-Agent, headers, browser JS info.",
    timeRestore: true, timeFrom: "now-7d", timeTo: "now",
    optionsJSON: JSON.stringify({ useMargins: true, syncColors: true, syncCursor: true, syncTooltips: false, hidePanelTitles: false }),
    panelsJSON: JSON.stringify(layout.map(([k, x, y, w, h], i) => ({
      type: typeOf(k), panelIndex: `p${i}`, gridData: { x, y, w, h, i: `p${i}` }, embeddableConfig: {}, panelRefName: `panel_p${i}`,
    }))),
    kibanaSavedObjectMeta: { searchSourceJSON: JSON.stringify({ query: { query: "", language: "kuery" }, filter: [] }) },
  },
  references: layout.map(([k], i) => ({ name: `panel_p${i}`, type: typeOf(k), id: idOf(k) })),
});

(async () => {
  // bulk_create treats objects as current-version (import would run legacy migrations on them).
  const r = await fetch(`${KIBANA}/api/saved_objects/_bulk_create?overwrite=true`, {
    method: "POST", headers: { "kbn-xsrf": "true", "Content-Type": "application/json" }, body: JSON.stringify(objs),
  });
  const j = await r.json();
  const errors = (j.saved_objects || []).filter((o) => o.error).map((o) => ({ id: o.id, error: o.error }));
  console.log(JSON.stringify({ status: r.status, created: (j.saved_objects || []).length - errors.length, errors, ...(j.saved_objects ? {} : { body: j }) }, null, 2));
  if (r.ok && !errors.length) console.log(`\nDashboard: ${KIBANA}/app/dashboards#/view/rd-dashboard`);
})();
