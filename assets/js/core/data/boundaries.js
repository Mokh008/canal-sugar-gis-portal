window.MKNexus = window.MKNexus || {};

/* Boundary repository: local storage is a durable offline cache; production
  synchronization uses only the centralized API service. */
MKNexus.Boundaries = (function () {
  const STORAGE_KEY = 'mknexus_boundaries_v2';
  const TYPES = ['governorate-group', 'administration', 'district', 'agricultural-zone'];

  // This app's internal type strings vs. the backend's CONFIG.ENTITY_TYPES
  // enum (mk-nexus-core/config.gs) — every GeoJSON action (createGeoJSON/
  // updateGeoJSON/getPolygon) validates EntityType against this exact set.
  const BACKEND_ENTITY_TYPE = {
    'governorate-group': 'Governorate',
    administration: 'Administration',
    district: 'District',
    'agricultural-zone': 'Agricultural_Zone',
  };

  function loadAll() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      console.error('[MK Nexus] Failed to load boundaries', e);
      return [];
    }
  }

  let store = loadAll();

  function persist() {
    MKNexus.KPI?.invalidate(); // totals follow the hierarchy, which may have just changed
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch (error) { console.warn('[MK Nexus] Boundary cache not saved', error); }
  }

  function parseMaybeJson(value) {
    if (typeof value !== 'string') return value || null;
    try { return JSON.parse(value); } catch { return null; }
  }

  function unwrapRows(data) {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.items)) return data.items;
    if (Array.isArray(data?.rows)) return data.rows;
    // getPolygon answers { versionCount, active } — the saved row sits under
    // `active`. Without this line a polygon saved on the server was never
    // read back, and every browser kept drawing its own local copy.
    if (data && 'active' in data) return data.active ? [data.active] : [];
    if (data?.geometry || data?.Polygon || data?.polygon) return [data];
    if (Array.isArray(data?.features)) return data.features.map((feature) => ({
      id: feature.id || feature.properties?.id || feature.properties?.BoundaryID,
      parentId: feature.properties?.parentId || feature.properties?.ParentID || null,
      type: feature.properties?.type || feature.properties?.EntityType,
      name: feature.properties?.name || feature.properties?.label || feature.properties?.Name,
      geometry: feature.geometry || feature.properties?.Polygon,
      metadata: feature.properties || {},
    }));
    return [];
  }

  function firstValue(row, keys) {
    return keys.map((key) => row?.[key]).find((value) => value !== undefined && value !== null && value !== '');
  }

  function typeForRow(row, typeHint) {
    if (typeHint) return typeHint;
    const value = String(firstValue(row, ['type', 'Type', 'entityType', 'EntityType']) || '').toLowerCase();
    if (value.includes('admin')) return 'administration';
    if (value.includes('district')) return 'district';
    if (value.includes('zone')) return 'agricultural-zone';
    return 'governorate-group';
  }

  function normalizeEntity(row, typeHint) {
    if (!row) return null;
    const type = typeForRow(row, typeHint);
    const id = firstValue(row, type === 'administration'
      ? ['id', 'ID', 'AdministrationID', 'administrationId', 'BoundaryID', 'boundaryId', 'EntityID', 'entityId']
      : type === 'district'
        ? ['id', 'ID', 'DistrictID', 'districtId', 'BoundaryID', 'boundaryId', 'EntityID', 'entityId']
        : ['id', 'ID', 'GovernorateID', 'governorateId', 'BoundaryID', 'boundaryId', 'EntityID', 'entityId']);
    if (!id) return null;
    const parentKeys = type === 'district'
      ? ['parentId', 'parentID', 'ParentID', 'AdministrationID', 'administrationId']
      : type === 'administration'
        ? ['parentId', 'parentID', 'ParentID', 'GovernorateID', 'governorateId']
        : ['parentId', 'parentID', 'ParentID'];
    const parentId = firstValue(row, parentKeys) || null;
    // Sheet cells hold geometry as a JSON *string*.
    const geometry = parseMaybeJson(row.geometry || row.Geometry || row.Polygon || row.polygon);
    return {
      id: String(id),
      parentId: parentId ? String(parentId) : null,
      type,
      name: String(firstValue(row, ['name', 'Name', 'NameEnglish', 'NameArabic', 'label', 'Label', 'GovernorateName', 'AdministrationName', 'DistrictName']) || 'Unnamed boundary'),
      geometry,
      metadata: { ...(row.metadata || {}), ...(row.properties || {}), color: firstValue(row, ['color', 'Color']) || row.metadata?.color || row.properties?.color || null },
      center: parseMaybeJson(row.center || row.Center),
      area: firstValue(row, ['area', 'Area']) || null,
      version: firstValue(row, ['version', 'Version']) || 0,
      createdAt: row.createdAt || row.CreatedAt || new Date().toISOString(),
      updatedAt: row.updatedAt || row.UpdatedAt || new Date().toISOString(),
    };
  }

  async function getEntities(type, parentId = null) {
    const action = { 'governorate-group': 'getGovernorates', administration: 'getAdministrations', district: 'getDistricts' }[type];
    if (!action) return [];
    const params = parentId
      ? type === 'district'
        ? { AdministrationID: parentId, administrationId: parentId, parentId }
        : { GovernorateID: parentId, governorateId: parentId, parentId }
      : {};
    const data = await MKNexus.ApiClient[action](params);
    return unwrapRows(data).map((row) => normalizeEntity(row, type)).filter(Boolean);
  }

  const sleep_ = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  // BUG FIX: confirmed live — a cold/idle Apps Script instance can take
  // longer than the client's 15s timeout to spin up (open the spreadsheet,
  // etc.), and the *first* hydrate() of a session fires a whole backlog of
  // these at once (see backfillGeometry_ below) — so that single slow
  // cold-start window was enough to time out every one of them together
  // (confirmed live: a fresh session got 0/34 with geometry, all logged as
  // TIMEOUT, not a per-entity error). A retry after a short pause almost
  // always lands on an Apps Script instance that's already warm from the
  // failed attempts, so it succeeds instead of being written off for the
  // rest of the session. Only retried for TIMEOUT — a real validation/auth
  // error (wrong id, 401, etc.) will just fail the same way again.
  const GEOMETRY_RETRY_DELAYS_MS = [1500, 3000];

  // BUG FIX: confirmed live — the backend has zero saved GeoJSON rows for
  // any of these entities at all (getPolygon returns `versionCount: 0,
  // active: null` for every one of them, fast and with no error — this
  // isn't a network/timeout problem, there's just nothing to return yet).
  // Every boundary ever drawn/edited only ever reached localStorage, never
  // the backend (see the postGeoJSON_ header comment below for why). Until
  // someone re-saves each boundary through the GIS Editor (which does sync
  // correctly now), a cold browser has no server-side source of truth to
  // fall back on — hence assets/js/core/data/boundaries-seed.js, a static
  // copy of known-good shapes bundled with the frontend itself. This is
  // only ever a last resort, tried after the backend lookup — a boundary
  // someone has actually saved to the backend always wins over the bundled
  // copy, so edits in the Editor still take effect for every browser once
  // they sync.
  function seedGeometryFor(entity) {
    const seeded = MKNexus.BoundariesSeed?.[entity.id];
    if (!seeded) return null;
    return { ...entity, ...seeded, fromSeed: true };
  }

  async function getEntityWithGeometry(entity) {
    if (entity.geometry) return entity;
    for (let attempt = 0; ; attempt++) {
      try {
        // BUG FIX: confirmed live — getPolygon's validateIdParam_ reads the
        // id specifically as `entityId` (camelCase) AND separately requires
        // `entityType` (also camelCase, and one of BACKEND_ENTITY_TYPE's
        // values — this app's own 'governorate-group' etc. never matches).
        // Every other casing/value sent here was silently ignored, so this
        // always failed. Kept the extra id casings since they're cheap and
        // this action's exact contract was never documented anywhere.
        const data = await MKNexus.ApiClient.getPolygon({
          entityId: entity.id,
          entityType: BACKEND_ENTITY_TYPE[entity.type] || entity.type,
          BoundaryID: entity.id,
          boundaryId: entity.id,
          id: entity.id,
        });
        const polygon = unwrapRows(data).map((row) => normalizeEntity(row, entity.type)).find((row) => row?.geometry);
        if (polygon) return { ...entity, ...polygon, id: entity.id, type: entity.type, name: entity.name, parentId: entity.parentId };
        return seedGeometryFor(entity) || entity;
      } catch (error) {
        const canRetry = error?.code === 'TIMEOUT' && attempt < GEOMETRY_RETRY_DELAYS_MS.length;
        if (!canRetry) {
          console.warn(`[MK Nexus] Polygon lookup failed for ${entity.id}: ${error.message}`);
          return seedGeometryFor(entity) || entity;
        }
        console.warn(`[MK Nexus] Polygon lookup timed out for ${entity.id}, retrying (attempt ${attempt + 2}/${GEOMETRY_RETRY_DELAYS_MS.length + 1})…`);
        await sleep_(GEOMETRY_RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  /* ---- Loading -----------------------------------------------------------
     hydrate() used to hold the whole map back until ~41 requests had come
     home (the three master lists were each fetched twice, then one
     getPolygon per boundary, two at a time). Now:
       1. showCached() — whatever this browser already knows + the bundled
          shapes, synchronously. The map paints from this straight away.
       2. sync() — one getGeoBundle request (backend/mk-nexus-core/
          geo-data.gs) refreshes names, shapes and KPIs in the background.
          On a server that doesn't have that action yet it falls back to the
          old per-entity actions, still in the background.
     onChange fires whenever there is something new to draw. */
  const NO_BUNDLE_KEY = 'mknexus_no_geo_bundle';

  function showCached() {
    let changed = false;
    store.forEach((boundary) => {
      if (boundary.geometry) return;
      const seeded = MKNexus.BoundariesSeed?.[boundary.id];
      if (!seeded) return;
      Object.assign(boundary, seeded, { fromSeed: true });
      changed = true;
    });
    if (changed) persist();
    return store.some((boundary) => boundary.geometry);
  }

  function mergeMasters(masters) {
    const byId = new Map(store.map((boundary) => [boundary.id, boundary]));
    masters.forEach((entity) => {
      const existing = byId.get(entity.id);
      if (existing) Object.assign(existing, { name: entity.name, parentId: entity.parentId, type: entity.type, metadata: { ...existing.metadata, ...entity.metadata } });
      else byId.set(entity.id, { ...entity });
      const target = byId.get(entity.id);
      if (entity.geometry) applyServerGeometry(target, entity);
    });
    store = Array.from(byId.values());
    persist();
    showCached();
  }

  // The server copy wins unless this browser holds a newer version that
  // hasn't reached the server (version is bumped on every local save).
  function applyServerGeometry(boundary, row) {
    if (!boundary || !row?.geometry) return false;
    const localIsNewer = boundary.geometry && !boundary.fromSeed && Number(boundary.version || 0) > Number(row.version || 0);
    if (localIsNewer) return false;
    Object.assign(boundary, { geometry: row.geometry, center: row.center || boundary.center, area: row.area || boundary.area, version: Number(row.version || 0), fromSeed: false });
    return true;
  }

  function isUnknownAction(error) { return /unknown action/i.test(error?.message || ''); }

  async function sync({ onChange } = {}) {
    if (!sessionStorage.getItem(NO_BUNDLE_KEY)) {
      try {
        const data = await MKNexus.ApiClient.getGeoBundle();
        mergeMasters([
          ...(data.governorates || []).map((row) => normalizeEntity(row, 'governorate-group')),
          ...(data.administrations || []).map((row) => normalizeEntity(row, 'administration')),
          ...(data.districts || []).map((row) => normalizeEntity(row, 'district')),
          ...(data.zones || []).map((row) => normalizeEntity(row, 'agricultural-zone')),
        ].filter(Boolean));
        (data.geometries || []).forEach((row) => {
          applyServerGeometry(getById(String(row.EntityID)), {
            geometry: parseMaybeJson(row.Geometry), center: parseMaybeJson(row.Center), area: row.Area, version: row.Version,
          });
        });
        persist();
        MKNexus.KPI.ingest(data.kpis || [], data.history || []);
        onChange?.();
        return { ok: true, bundle: true };
      } catch (error) {
        if (!isUnknownAction(error)) return { ok: false, error };
        sessionStorage.setItem(NO_BUNDLE_KEY, '1');
      }
    }
    return syncLegacy({ onChange });
  }

  async function syncLegacy({ onChange }) {
    const kpis = MKNexus.KPI.loadAllFromServer().then(() => onChange?.()).catch(() => {});
    const results = await Promise.allSettled([
      getEntities('governorate-group'), getEntities('administration'), getEntities('district'),
      MKNexus.ApiClient.getZones().then((data) => unwrapRows(data).map((row) => normalizeEntity(row, 'agricultural-zone')).filter(Boolean)),
    ]);
    const rejected = results.filter((result) => result.status === 'rejected');
    if (rejected.length === results.length) return { ok: false, error: rejected[0].reason };
    if (rejected.length) console.warn('[MK Nexus] Boundary sync partially failed:', rejected.map((result) => result.reason?.message));
    mergeMasters(results.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])));
    onChange?.();
    await kpis;

    // Shapes nobody has confirmed against the server yet (missing, or drawn
    // from the bundled copy). Runs after the map is already usable.
    const unconfirmed = getAll().filter((b) => (!b.geometry || b.fromSeed) && b.type !== 'agricultural-zone');
    let redraw = false;
    let cursor = 0;
    const worker = async () => {
      while (cursor < unconfirmed.length) {
        const boundary = getById(unconfirmed[cursor++].id);
        if (!boundary) continue;
        const { geometry, ...bare } = boundary;
        const resolved = await getEntityWithGeometry(bare);
        if (resolved.geometry && !resolved.fromSeed && applyServerGeometry(boundary, resolved)) redraw = true;
        else if (!boundary.geometry && resolved.geometry) { Object.assign(boundary, { geometry: resolved.geometry, center: resolved.center, fromSeed: true }); redraw = true; }
      }
    };
    await Promise.all([worker(), worker()]);
    if (redraw) { persist(); onChange?.(); }
    return { ok: true, bundle: false };
  }

  function featureFor(boundary) {
    return toFeatureCollection([boundary]).features[0];
  }

  // BUG FIX: createGeoJSON/updateGeoJSON go through this dedicated request
  // instead of the generic MKNexus.ApiClient — confirmed live (by calling
  // the backend directly) that its validateIdParam_ check
  // (mk-nexus-core/validation.gs) reads EntityID from the URL query string
  // (context.params / e.parameter), not the JSON POST body. ApiClient's
  // generic POST helper (api/client.js) only ever puts write-action
  // fields in the body — so every polygon drawn/edited through the GIS
  // Editor has always failed this check server-side and never actually
  // reached the backend; it only ever lived in this browser's
  // localStorage (see this file's header comment). `Geometry` (not the
  // `Polygon` key this used to send) is also JSON.stringify'd here
  // because the backend's validateJsonString_ parses it expecting a JSON
  // *string*, not a nested object.
  //
  // This same "ID belongs in the URL, not just the body" contract likely
  // affects other write actions too (createGovernorate, updateAdministration,
  // etc. all funnel through the same validateIdParam_) — not changed here
  // since it wasn't verified against a live failure the way this one was;
  // worth testing if those turn out to have the same silent-failure issue.
  function postGeoJSON_(action, { entityId, entityType, geometry, center, area, version }) {
    const config = MKNexus.ApiConfig;
    const url = new URL(config.baseUrl);
    url.searchParams.set('action', action);
    const token = sessionStorage.getItem(config.sessionStorageKey) || localStorage.getItem(config.sessionStorageKey);
    if (token) url.searchParams.set('token', token);
    if (entityId != null) url.searchParams.set('EntityID', String(entityId));
    if (entityType) url.searchParams.set('EntityType', entityType);
    const body = {
      action,
      ...(token ? { token } : {}),
      ...(entityId != null ? { EntityID: String(entityId) } : {}),
      EntityType: entityType,
      ...(geometry ? { Geometry: JSON.stringify(geometry) } : {}),
      Center: center,
      Area: area,
      Version: version,
    };
    return fetch(url.toString(), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      credentials: 'omit',
    }).then((response) => {
      if (!response.ok) throw new Error(`Backend request failed with HTTP ${response.status}.`);
      return response.json();
    }).then((payload) => {
      if (!payload || payload.success === false) throw new Error(payload?.message || 'Backend request failed.');
      return payload.data;
    });
  }

  // Every write here is optimistic: the local cache (and localStorage) is
  // already updated by the time this fires, so a failure here means local
  // state and the backend have silently diverged unless the user is told.
  function push(operation, label, payload, boundaryName) {
    return operation(payload).catch((error) => {
      console.warn(`[MK Nexus] ${label} synchronization failed: ${error.message}`);
      MKNexus.Toast?.error(
        `Couldn't save "${boundaryName || 'this boundary'}" to the server — your change is only saved on this device. ${error.message || ''}`.trim(),
        { duration: 8000 }
      );
      throw error;
    });
  }

  function generateId(type) {
    const prefix = { 'governorate-group': 'GRP', administration: 'ADM', district: 'DST', 'agricultural-zone': 'AGZ' }[type] || 'GEO';
    return `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 1000)}`;
  }

  function create({ type, name, parentId = null, geometry, metadata = {}, color = null, icon = null }) {
    if (!TYPES.includes(type)) throw new Error(`Invalid boundary type: ${type}`);
    const boundary = {
      id: generateId(type),
      parentId: parentId || null,
      type,
      name: name || `Untitled ${type}`,
      geometry,
      metadata: { ...metadata, color, icon },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.push(boundary);
    persist();
    push(MKNexus.ApiClient.createGeoJSON, 'createGeoJSON', { geojson: featureFor(boundary), boundary }, boundary.name).catch(() => {});
    return boundary;
  }

  function update(id, patch) {
    const b = store.find((x) => x.id === id);
    if (!b) return null;
    Object.assign(b, patch, { updatedAt: new Date().toISOString() });
    persist();
    push(MKNexus.ApiClient.updateGeoJSON, 'updateGeoJSON', { id, geojson: featureFor(b), boundary: b }, b.name).catch(() => {});
    return b;
  }

  function upsertEntity(entity) {
    const existing = getById(entity.id);
    if (existing) {
      if (entity.geometry && !existing.geometry) {
        Object.assign(existing, { geometry: entity.geometry, center: entity.center, area: entity.area, version: entity.version });
        persist();
      }
      return existing;
    }
    const boundary = {
      id: String(entity.id),
      parentId: entity.parentId || null,
      type: entity.type,
      name: entity.name,
      geometry: entity.geometry || null,
      metadata: { ...(entity.metadata || {}) },
      center: entity.center || null,
      area: entity.area || null,
      version: entity.version || 0,
      createdAt: entity.createdAt || new Date().toISOString(),
      updatedAt: entity.updatedAt || new Date().toISOString(),
    };
    store.push(boundary);
    persist();
    return boundary;
  }

  function updateGeometry(id, { entityType, geometry, center, area, version }) {
    const boundary = store.find((item) => item.id === String(id));
    if (!boundary) return null;
    const next = { geometry, center, area, version, fromSeed: false, updatedAt: new Date().toISOString() };
    Object.assign(boundary, next);
    persist();
    push(
      // The backend only accepts updateGeoJSON once a GeoJSON row already
      // exists for this entity — confirmed live: it rejects with "No
      // existing geometry for <Type> "<ID>". Use createGeoJSON first."
      // otherwise. Every boundary's very first sync ever attempted was a
      // createGeoJSON call that failed silently from the same EntityID
      // bug fixed above, so nothing has a row yet — this fallback makes
      // the first successful sync for each entity self-heal (create) and
      // every one after that a normal update, with no separate manual
      // "create" pass needed.
      (payload) => postGeoJSON_('updateGeoJSON', payload).catch((error) => {
        if (/use createGeoJSON first/i.test(error.message || '')) {
          return postGeoJSON_('createGeoJSON', payload);
        }
        throw error;
      }),
      'updateGeoJSON',
      { entityId: id, entityType, geometry, center, area, version },
      boundary.name
    ).catch(() => {});
    return boundary;
  }

  function replaceAll(nextStore) {
    store = nextStore.map((boundary) => ({ ...boundary, metadata: { ...(boundary.metadata || {}) } }));
    persist();
    return getAll();
  }

  function duplicate(id) {
    const original = getById(id);
    if (!original) return null;
    return create({
      ...original,
      name: `${original.name} Copy`,
      geometry: JSON.parse(JSON.stringify(original.geometry)),
      metadata: { ...original.metadata, duplicatedFrom: original.id },
    });
  }

  function remove(id) {
    const toRemove = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      store.forEach((b) => {
        if (b.parentId && toRemove.has(b.parentId) && !toRemove.has(b.id)) {
          toRemove.add(b.id);
          changed = true;
        }
      });
    }
    // Captured before filtering — once removed from `store`, there's
    // nothing left to read a name from for the failure toast below.
    const removedNames = new Map(store.filter((b) => toRemove.has(b.id)).map((b) => [b.id, b.name]));
    const removedTypes = new Map(store.filter((b) => toRemove.has(b.id)).map((b) => [b.id, b.type]));
    store = store.filter((b) => !toRemove.has(b.id));
    persist();
    // Same "ID belongs in the URL" contract as create/update above.
    toRemove.forEach((removedId) => push((payload) => postGeoJSON_('deleteGeoJSON', payload), 'deleteGeoJSON', { entityId: removedId, entityType: BACKEND_ENTITY_TYPE[removedTypes.get(removedId)] }, removedNames.get(removedId)).catch(() => {}));
    return Array.from(toRemove);
  }

  function getAll() { return store.slice(); }
  function getById(id) { return store.find((b) => b.id === id) || null; }
  function getByType(type) { return store.filter((b) => b.type === type); }
  function getChildren(parentId) { return store.filter((b) => b.parentId === parentId); }

  function toFeatureCollection(list = store) {
    return {
      type: 'FeatureCollection',
      features: list.map((b) => ({
        type: 'Feature',
        id: b.id,
        properties: {
          ...b.metadata,
          id: b.id,
          parentId: b.parentId,
          type: b.type,
          name: b.name,
          label: b.metadata?.label || b.name,
          color: b.metadata?.color || null,
          icon: b.metadata?.icon || null,
        },
        geometry: b.geometry,
      })),
    };
  }

  return { create, update, updateGeometry, upsertEntity, remove, duplicate, replaceAll, showCached, sync, getEntities, getEntityWithGeometry, getAll, getById, getByType, getChildren, toFeatureCollection, BACKEND_ENTITY_TYPE, TYPES };
})();