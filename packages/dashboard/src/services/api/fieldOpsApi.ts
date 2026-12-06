// packages/dashboard/src/services/api/fieldOpsApi.ts
//
// Typed client for Field Operations (packages/backend/app/api/v1/endpoints/
// field_operations.py). Administrators use /field-ops, field officers
// /officer/ops. Nothing here filters for security: the API scopes every call
// to the caller's role, districts and tasks, and the database re-checks
// location and assignment rules.
import apiClient from '@/utils/axios'

export interface Polygonal {
  type: 'Polygon' | 'MultiPolygon'
  coordinates: number[][][] | number[][][][]
}

export interface Inspection {
  inspection_id: string
  source: 'ai' | 'admin' | 'officer'
  status: string
  status_label: string
  hazard: string
  title: string
  instructions: string | null
  observations: string | null
  priority: 'low' | 'normal' | 'high' | 'urgent'
  due_at: string | null
  region_id: string
  district: string | null
  province: string | null
  precision: 'point' | 'polygon' | 'district'
  latitude: number | null
  longitude: number | null
  area_ha: number | null
  containment: 'inside' | 'border_margin' | null
  position_source: string | null
  gps_accuracy_m: number | null
  position_adjusted: boolean
  locality_id: number | null
  detection_id: string | null
  assigned_to: string | null
  assigned_username: string | null
  assigned_name: string | null
  assigned_by: string | null
  assigned_at: string | null
  created_by: string
  created_by_user_id: string | null
  created_at: string
  updated_at: string
  accepted_at: string | null
  started_at: string | null
  submitted_at: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  review_notes: string | null
  closed_at: string | null
  district_lat: number | null
  district_lon: number | null
  boundary?: Polygonal | null
}

export interface HistoryEvent {
  id: number
  occurred_at: string
  actor: string
  actor_role: string | null
  action: string
  from_status: string | null
  to_status: string | null
  from_officer_username: string | null
  to_officer_username: string | null
  remarks: string | null
}

export interface InspectionReport {
  id: number
  submitted_by: string
  submitted_at: string
  observed_at: string
  latitude: number
  longitude: number
  gps_accuracy_m: number | null
  position_source: string
  position_adjusted: boolean
  containment: string | null
  boundary: Polygonal | null
  area_ha: number | null
  observed_condition: string
  severity: string | null
  drought_findings: string | null
  flood_findings: string | null
  stress_findings: string | null
  notes: string | null
  verification_result: string
}

export interface Evidence {
  id: number
  report_id: number | null
  content_type: string
  size_bytes: number
  sha256: string
  latitude: number | null
  longitude: number | null
  caption: string | null
  uploaded_by: string
  uploaded_at: string
  url: string
}

export interface Detection {
  detection_id: string
  hazard: string
  region_id: string
  district: string | null
  province: string | null
  source_table: string
  source_id: string
  source_dataset: string | null
  model_version: string | null
  observed_on: string
  detected_at: string
  severity: string | null
  score: number | null
  confidence?: number | null
  affected_area_km2: number | null
  precision: 'polygon' | 'district'
  latitude: number | null
  longitude: number | null
  status: 'candidate' | 'tasked' | 'dismissed'
  decided_by: string | null
  decided_at: string | null
  decision_notes: string | null
  environment?: EnvironmentSnapshot | null
  evidence?: Record<string, unknown> | null
  geometry?: Polygonal | null
  inspection_id?: string | null
  inspection_status?: string | null
}

export interface InspectionDetail extends Inspection {
  history: HistoryEvent[]
  reports: InspectionReport[]
  evidence: Evidence[]
  detection: Detection | null
  gps_quality: 'good' | 'fair' | 'poor' | 'unknown' | null
}

export interface EnvironmentSnapshot {
  scope: string
  indicators: { dataset: string; metric: string; value: number; unit: string; observation_date: string }[]
  hazards: { hazard: string; reference_date: string; score: number | null; level: string | null; confidence: number | null; reason: string | null }[]
  ndwi: { available: boolean; note: string }
  point?: {
    latitude: number
    longitude: number
    flood_extent: { observation_date: string | null; inside_mapped_inundation: boolean | null; note?: string }
  } | null
  region_id?: string
}

export interface Containment {
  status: 'inside' | 'border_margin' | 'other_district' | 'outside' | 'no_boundary'
  distance_m: number | null
  at_region: string | null
  at_district: string | null
}

export interface LocateResult {
  latitude: number
  longitude: number
  district: { region_id: string; district: string | null; province: string | null } | null
  containment?: Containment
  in_my_districts?: boolean
}

export interface ReferenceStatus {
  levels: { level: string; available: boolean; count: number; sources: string[] }[]
  districts: { source: string; simplify_metres: number; loaded_at: string; districts: number } | null
  hierarchy: string[]
  available: string[]
  missing: string[]
  note: string
}

export interface Locality {
  id: number
  level: string
  name: string
  name_alt: string | null
  parent_name: string | null
  region_id: string | null
  district: string | null
  source: string
  lat: number
  lon: number
  geometry: GeoJSON.Geometry
}

export interface BoundaryFeature {
  type: 'Feature'
  geometry: GeoJSON.Geometry
  properties: {
    region_id: string
    district: string | null
    province: string | null
    area_km2: number
    source: string
    simplify_metres: number
    loaded_at: string
    label_lat: number
    label_lon: number
  }
}

export interface OfficerOption {
  id: string
  username: string
  full_name: string | null
  email: string
  region_ids: string[]
  open_tasks: number
}

export interface FieldOpsSummary {
  checked_at: string
  totals: {
    inspections: number
    ai_generated: number
    admin_created: number
    officer_discovered: number
    pending_approval: number
    active: number
    awaiting_review: number
    completed: number
    rejected: number
    cancelled: number
  }
  by_status: Record<string, number>
  by_source: Record<string, number>
  detections: { candidate: number; tasked: number; dismissed: number }
  coverage: {
    region_id: string
    district: string | null
    province: string | null
    officers: number
    total: number
    active: number
    pending: number
    awaiting_review: number
    verified: number
    rejected: number
    last_activity: string | null
  }[]
  workload: {
    id: string
    username: string
    full_name: string | null
    is_active: boolean
    region_ids: string[]
    active: number
    awaiting_review: number
    verified: number
    overdue: number
  }[]
  points: MapPoint[]
}

export interface MapPoint {
  inspection_id: string
  source: string
  status: string
  hazard: string
  priority: string
  title: string
  precision: string
  region_id: string
  district: string | null
  lat: number | null
  lon: number | null
  updated_at: string
}

export interface FieldOpsSettings {
  ai_task_policy: 'require_approval' | 'auto_assign'
  officer_discovery_policy: 'require_approval' | 'auto_assign'
  ai_min_flood_patch_km2: number
  ai_max_flood_patches_per_district: number
  ai_max_age_days: number
  duplicate_radius_m: number
  border_margin_m: number
}

export interface ScanResult {
  scanned_flood_runs: number
  scanned_events: number
  candidates_created: number
  duplicates_skipped: number
  tasks_created: number
  tasks_pending_approval: number
  tasks_unassigned: number
  rejected_by_validation: { dedupe_key: string; reason: string }[]
  notes: string[]
}

export interface LocationIn {
  latitude: number
  longitude: number
  position_source: 'gps' | 'map_pin' | 'coordinates' | 'locality'
  gps_accuracy_m?: number | null
  position_adjusted?: boolean
}

export interface CreateInspectionIn {
  region_id?: string | null
  hazard: string
  title: string
  instructions?: string | null
  priority: string
  due_at?: string | null
  officer_id?: string | null
  location?: LocationIn | null
  boundary?: Polygonal | null
  locality_id?: number | null
  allow_duplicate?: boolean
  remarks?: string | null
}

export interface DiscoveryIn {
  region_id: string
  hazard: string
  title: string
  observations: string
  priority: string
  location: LocationIn
  boundary?: Polygonal | null
}

export interface ReportIn {
  observed_at: string
  location: LocationIn
  boundary?: Polygonal | null
  observed_condition: string
  severity?: string | null
  drought_findings?: string | null
  flood_findings?: string | null
  stress_findings?: string | null
  notes?: string | null
  verification_result: string
}

export interface NotificationItem {
  id: number
  inspection_id: string | null
  kind: string
  message: string
  created_at: string
  read_at: string | null
  email_status: string | null
}

export interface OfficerOpsSummary {
  by_status: Record<string, number>
  active: number
  overdue: number
  unread_notifications: number
  discovery_policy: string
  border_margin_m: number
  gps: { good_m: number; fair_m: number }
}

const enc = encodeURIComponent
type One = { inspection: InspectionDetail }

function upload(path: string, file: File, extra: Record<string, string | number | null | undefined>) {
  const form = new FormData()
  form.append('file', file)
  for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') form.append(k, String(v))
  return apiClient.post<{ evidence: { id: number; url: string } }>(path, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 60_000,
  })
}

/** Evidence bytes as an object URL the caller must revoke. */
export async function evidenceObjectUrl(url: string): Promise<string> {
  const { data } = await apiClient.get<Blob>(url, { responseType: 'blob' })
  return URL.createObjectURL(data)
}

export const adminOpsApi = {
  summary: async () => (await apiClient.get<FieldOpsSummary>('/field-ops/summary', { timeout: 60_000 })).data,
  list: async (params: { status?: string; source?: string; region_id?: string; officer_id?: string } = {}) =>
    (await apiClient.get<{ count: number; inspections: Inspection[] }>('/field-ops/inspections', { params })).data,
  detail: async (id: string) => (await apiClient.get<One>(`/field-ops/inspections/${enc(id)}`)).data,
  create: async (body: CreateInspectionIn) => (await apiClient.post<One>('/field-ops/inspections', body)).data,
  approve: async (id: string, body: { officer_id?: string | null; priority?: string; due_at?: string | null; instructions?: string; remarks?: string }) =>
    (await apiClient.post<One>(`/field-ops/inspections/${enc(id)}/approve`, body)).data,
  reject: async (id: string, remarks: string) =>
    (await apiClient.post<One>(`/field-ops/inspections/${enc(id)}/reject`, { remarks })).data,
  cancel: async (id: string, remarks: string) =>
    (await apiClient.post<One>(`/field-ops/inspections/${enc(id)}/cancel`, { remarks })).data,
  reassign: async (id: string, officer_id: string, remarks: string) =>
    (await apiClient.post<One>(`/field-ops/inspections/${enc(id)}/reassign`, { officer_id, remarks })).data,
  review: async (id: string, action: 'start_review' | 'verify' | 'reject' | 'return', remarks?: string) =>
    (await apiClient.post<One>(`/field-ops/inspections/${enc(id)}/review`, { action, remarks })).data,
  detections: async (status?: string) =>
    (await apiClient.get<{ count: number; detections: Detection[] }>('/field-ops/detections', { params: status ? { status } : {} })).data,
  detection: async (id: string) => (await apiClient.get<{ detection: Detection }>(`/field-ops/detections/${enc(id)}`)).data,
  scan: async () => (await apiClient.post<ScanResult>('/field-ops/detections/scan', undefined, { timeout: 300_000 })).data,
  taskFromDetection: async (id: string, body: { officer_id?: string | null; priority?: string; remarks?: string }) =>
    (await apiClient.post<One>(`/field-ops/detections/${enc(id)}/task`, body)).data,
  dismiss: async (id: string, remarks: string) =>
    (await apiClient.post<{ detection: Detection }>(`/field-ops/detections/${enc(id)}/dismiss`, { remarks })).data,
  officers: async (regionId?: string | null) =>
    (await apiClient.get<{ officers: OfficerOption[] }>('/field-ops/officers', { params: regionId ? { region_id: regionId } : {} })).data,
  settings: async () => (await apiClient.get<{ settings: FieldOpsSettings; policies: string[] }>('/field-ops/settings')).data,
  saveSettings: async (body: Partial<FieldOpsSettings>) =>
    (await apiClient.put<{ settings: FieldOpsSettings }>('/field-ops/settings', body)).data,
  reference: async () => (await apiClient.get<ReferenceStatus>('/field-ops/geo/reference-status')).data,
  locate: async (lat: number, lon: number, regionId?: string | null) =>
    (await apiClient.get<LocateResult>('/field-ops/geo/locate', { params: { lat, lon, region_id: regionId || undefined } })).data,
  localities: async (q: string, regionId?: string | null) =>
    (await apiClient.get<{ results: Locality[]; reference: ReferenceStatus }>('/field-ops/geo/localities', { params: { q, region_id: regionId || undefined } })).data,
  boundary: async (regionId: string) =>
    (await apiClient.get<BoundaryFeature>(`/field-ops/geo/districts/${enc(regionId)}/boundary`)).data,
  environment: async (regionId: string, lat?: number | null, lon?: number | null) =>
    (await apiClient.get<EnvironmentSnapshot>('/field-ops/environment', { params: { region_id: regionId, lat: lat ?? undefined, lon: lon ?? undefined } })).data,
  notifications: async () => (await apiClient.get<{ unread: number; notifications: NotificationItem[] }>('/field-ops/notifications')).data,
  markRead: async (ids?: number[]) => (await apiClient.post<{ marked: number }>('/field-ops/notifications/read', { ids: ids ?? null })).data,
}

export const officerOpsApi = {
  summary: async () => (await apiClient.get<OfficerOpsSummary>('/officer/ops/summary')).data,
  list: async (scope: 'all' | 'active' | 'proposals' | 'closed' = 'all') =>
    (await apiClient.get<{ count: number; inspections: Inspection[] }>('/officer/ops/inspections', { params: { scope } })).data,
  detail: async (id: string) => (await apiClient.get<One>(`/officer/ops/inspections/${enc(id)}`)).data,
  accept: async (id: string, remarks?: string) =>
    (await apiClient.post<One>(`/officer/ops/inspections/${enc(id)}/accept`, { remarks: remarks || null })).data,
  start: async (id: string, remarks?: string) =>
    (await apiClient.post<One>(`/officer/ops/inspections/${enc(id)}/start`, { remarks: remarks || null })).data,
  report: async (id: string, body: ReportIn) =>
    (await apiClient.post<One & { report_id: number }>(`/officer/ops/inspections/${enc(id)}/reports`, body)).data,
  uploadEvidence: async (id: string, file: File, meta: { latitude?: number | null; longitude?: number | null; caption?: string | null }) =>
    (await upload(`/officer/ops/inspections/${enc(id)}/evidence`, file, meta)).data,
  discover: async (body: DiscoveryIn) => (await apiClient.post<One>('/officer/ops/discoveries', body)).data,
  reference: async () => (await apiClient.get<ReferenceStatus>('/officer/ops/geo/reference-status')).data,
  locate: async (lat: number, lon: number, regionId?: string | null) =>
    (await apiClient.get<LocateResult>('/officer/ops/geo/locate', { params: { lat, lon, region_id: regionId || undefined } })).data,
  localities: async (q: string) =>
    (await apiClient.get<{ results: Locality[]; reference: ReferenceStatus }>('/officer/ops/geo/localities', { params: { q } })).data,
  boundary: async (regionId: string) =>
    (await apiClient.get<BoundaryFeature>(`/officer/ops/geo/districts/${enc(regionId)}/boundary`)).data,
  environment: async (regionId: string, lat?: number | null, lon?: number | null) =>
    (await apiClient.get<EnvironmentSnapshot>('/officer/ops/environment', { params: { region_id: regionId, lat: lat ?? undefined, lon: lon ?? undefined } })).data,
  notifications: async () => (await apiClient.get<{ unread: number; notifications: NotificationItem[] }>('/officer/ops/notifications')).data,
  markRead: async (ids?: number[]) => (await apiClient.post<{ marked: number }>('/officer/ops/notifications/read', { ids: ids ?? null })).data,
}
