// packages/dashboard/src/services/api/mlAdminApi.ts
//
// Typed client for the ML Intelligence admin views (/ml/admin/*).
//
// Every number here is the backend's: the artifact's model card, the training
// pipeline's evaluation report (served only when it matches the deployed model),
// the model registry and stored forecasts. The dashboard formats them; it never
// derives a metric.
import apiClient from '@/utils/axios'

export type ModelStatus = 'TRAINED' | 'NOT_TRAINED' | 'FAILED' | 'TRAINING'

export interface ClassMetrics {
  n_samples?: number
  accuracy?: number | null
  f1_macro?: number | null
  f1_weighted?: number | null
  precision_macro?: number | null
  recall_macro?: number | null
  precision_weighted?: number | null
  recall_weighted?: number | null
  roc_auc_macro?: number | null
  log_loss?: number | null
  per_class?: Record<string, { precision: number; recall: number; f1: number; support: number }>
  confusion_matrix?: number[][]
  roc_auc_per_class?: Record<string, number | null>
  labels_in_macro?: string[]
}

export interface SeedStat {
  mean: number
  std: number
  values: number[]
}

export interface ComparisonRow {
  key: string
  label: string
  family: string
  train_macro: number | null
  val_macro: number | null
  test_macro: number | null
  test_weighted: number | null
  test_acc?: number | null
  test_auc?: number | null
  gap_val_macro: number | null
  overfitting: boolean
  train_seconds?: number | null
  size_mb?: number | null
}

export interface PipelineReport {
  available: boolean
  reason?: string
  class_names?: string[]
  params?: Record<string, unknown>
  training_seconds?: number | null
  n_features?: number | null
  best_iteration?: number | null
  splits?: {
    training: ClassMetrics | null
    validation: ClassMetrics | null
    test_argmax: ClassMetrics | null
    test_served: ClassMetrics | null
  }
  calibration?: Record<string, Record<string, number>> | null
  learning_curve?: { metric: string; step: number; training: number[]; validation: number[] } | null
}

export interface SplitUsage {
  feature: string
  splits: number
  share: number
  trees: number
  rank: number | null
}

export interface DeployedModel {
  status: ModelStatus
  detail: string | null
  model?: string
  model_version?: string
  exported_at?: string
  horizon_days?: number
  task?: string
  label?: string
  // Keys differ by producer: train/validation/test (first export), training/
  // validation/holdout (retrained classifier), training/early_stopping/holdout
  // (score regression).
  training_period?: Record<string, string>
  kept_seed?: number
  best_iteration?: number
  n_trees?: number
  n_features?: number
  features?: string[]
  metrics?: {
    training: ClassMetrics
    validation: ClassMetrics
    test_argmax: ClassMetrics
    test_served: ClassMetrics
  }
  seed_summary?: Record<string, SeedStat | number[]>
  overfitting_gap?: number | null
  comparison?: { rows: ComparisonRow[]; persistence: ComparisonRow } | null
  format?: string
  /** How the deployed artifact turns its output into the served class (read from the artifact). */
  forecast_rule?: string
  notes?: string[]
  evaluation_type?: 'classification'
  class_names?: string[]
  report?: PipelineReport
  split_usage?: SplitUsage[]
}

export interface SpecificationModel {
  model: string
  artifact: string
  purpose: string
  params: { n_estimators: number; max_depth: number; learning_rate: number }
  validation: string
  target: string
  features: string[]
  benchmarks: { r2_min: number; f1_min: number }
  pipeline: string
  status: ModelStatus
  detail: string | null
  version?: string | null
  trained_at?: string | null
  metrics: {
    f1_macro: number | null
    r2_ordinal: number | null
    rmse_ordinal: number | null
    n_test: number | null
    confusion_matrix: number[][] | null
  } | null
  meets_target?: boolean | null
}

export interface ModelVersionRow {
  model_version: string
  algorithm: string | null
  trained_at: string | null
  dataset: Record<string, string | null> | null
  parameters: Record<string, unknown> | null
  evaluation: string
  performance: { f1_macro?: number | null; accuracy?: number | null } | null
  status: 'ACTIVE' | 'CANDIDATE' | 'PREVIOUS' | 'EXPERIMENTAL' | 'FAILED'
  registry_status?: string
  registered: boolean
  forecasts: number
}

export interface SplitInfo {
  rows: number
  regions: number
  start: string
  end: string
  share: number | null
  class_counts: Record<string, number>
}

export interface CandidateModel {
  key: 'xgboost' | 'catboost' | string
  label: string
  params: Record<string, unknown> | null
  param_set?: string | null
  seed: number | null
  best_iteration: number | null
  training_seconds: number | null
  model_size_mb: number | null
  n_features: number | null
  class_names: string[] | null
  splits: Partial<Record<'training' | 'validation' | 'test_uncalibrated' | 'test', ClassMetrics>>
  seed_summary: Record<string, SeedStat | number[]> | null
  learning_curve: { metric: string; step: number; training: number[]; validation: number[] } | null
  decision_rule: { temperature: number | null; class_bias: number[] | null }
  feature_importance: Array<{ feature: string; importance: number; share: number; rank: number }>
  importance_method: string
}

/** Published by packages/ml-pipeline/training/publish_report.py. */
export interface TrainingReport {
  run: string | null
  published_at: string
  data: {
    source: string
    observations: number | null
    districts: number
    horizon_days: number
    label: string
    features: number
    spi_fit_end: string | null
    train_end: string
    val_end: string
    persistence_accuracy: Record<string, number> | null
  }
  split: Record<'training' | 'validation' | 'test', SplitInfo>
  split_total: number
  models: CandidateModel[]
  deployed_on_same_split: {
    model_version: string
    evaluated_at: string
    splits: Record<'training' | 'validation' | 'test', { argmax: ClassMetrics; served: ClassMetrics }>
  } | null
}

export interface MlOverview {
  status: string
  deployed: DeployedModel
  specification: SpecificationModel
  dataset: {
    training_records: number | null
    validation_records: number | null
    test_records: number | null
    total_records: number | null
    feature_count: number | null
    period: { train: string; validation: string; test: string } | null
    missing_values: number | null
    district_count: number | null
    unit: string
  }
  feature_availability: {
    source: { source_version: string | null; is_loaded_version: boolean; records: number } | null
    rows: Array<{
      feature: string
      model_columns: string[]
      in_model: boolean
      present: number | null
      missing: number | null
    }>
  }
  versions: ModelVersionRow[]
  predictions_by_version: Record<
    string,
    {
      forecasts: number
      evaluated: number
      first_reference_date: string | null
      last_target_date: string | null
      last_generated_at: string | null
      districts: number
    }
  >
  cross_validation: { available: boolean; reason: string }
  training_report: TrainingReport | null
  training: { dispatch_configured: boolean; workflow: string; trains: string }
}

export interface AdminPrediction {
  region_id: string
  district: string | null
  province: string | null
  prediction_date: string
  forecast_date: string
  horizon_days: number
  current_class: string | null
  predicted_class: string | null
  confidence: number | null
  actual_class: string | null
  class_error: number | null
  correct: boolean | null
  model_version: string
  is_loaded_version: boolean
  generated_at: string | null
  evaluated_at: string | null
}

export interface AdminPredictionList {
  status: string
  data_source: 'gv_predictions' | 'no_data'
  loaded_model_version: string | null
  count: number
  limit: number
  predictions: AdminPrediction[]
  evaluated: number
  hits: number
  facets: { model_versions: string[]; provinces: string[]; classes: string[] }
  detail: string | null
}

export interface PredictionQuery {
  province?: string
  district?: string
  region_id?: string
  date_from?: string
  date_to?: string
  predicted_class?: string
  model_version?: string
  limit?: number
}

export type TrainingState = 'QUEUED' | 'TRAINING' | 'COMPLETED' | 'FAILED' | 'UNKNOWN'

export interface TrainingRun {
  run_id: number
  run_number: number
  state: TrainingState
  github_status: string
  conclusion: string | null
  trigger: string
  created_at: string
  started_at: string | null
  updated_at: string | null
  commit: string | null
  url: string | null
}

export interface TrainingRunsResponse {
  status: string
  configured: boolean
  workflow?: string
  runs: TrainingRun[]
  detail: string | null
}

const clean = (q: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== ''))

export const mlAdminApi = {
  overview: async () => (await apiClient.get<MlOverview>('/ml/admin/overview')).data,
  predictions: async (query: PredictionQuery) =>
    (await apiClient.get<AdminPredictionList>('/ml/admin/predictions', { params: clean({ ...query }) })).data,
  trainingRuns: async () => (await apiClient.get<TrainingRunsResponse>('/ml/admin/training-runs')).data,
}
