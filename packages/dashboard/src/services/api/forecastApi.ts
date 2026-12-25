// packages/dashboard/src/services/api/forecastApi.ts
//
// Typed client for the drought forecast (/ml/predict*, /ml/models).
//
// The backend stores one forecast per district per day (daily batch job) and
// re-runs the model live for a single district. Every field below is the
// backend's: the dashboard computes only counts and orderings, never a
// probability or a class.
import apiClient from '@/utils/axios'

export const DROUGHT_CLASSES = ['Normal', 'Watch', 'Moderate', 'Severe', 'Extreme'] as const
export type DroughtClass = (typeof DROUGHT_CLASSES)[number]

export interface ForecastSummary {
  region_id: string
  district: string | null
  province: string | null
  /** Latest day with every model input available (rainfall lags MODIS). */
  data_as_of: string
  /** data_as_of + horizon_days: the day the forecast is for. */
  prediction_date: string
  horizon_days: number
  current_class: number | null
  current_class_name: DroughtClass | null
  current_score: number | null
  /** The drought score the model expects, 0 (driest) to 100. */
  forecast_score?: number | null
  predicted_class: number | null
  class_name: DroughtClass
  probabilities: Record<DroughtClass, number> | null
  confidence: number | null
  model: string
  model_version: string
  generated_at: string | null
  inference: 'live' | 'stored'
  /** Filled once the forecast's target date has been observed. */
  actual_class_name: DroughtClass | null
}

export interface ForecastDetail extends ForecastSummary {
  inference_ms: number | null
  missing_inputs: string[]
  disclaimer: string
}

export interface ForecastList {
  model_version: string
  count: number
  data_source: 'gv_predictions' | 'no_data'
  by_class: Partial<Record<DroughtClass, number>>
  data_as_of: { min: string; max: string } | null
  predictions: ForecastSummary[]
  disclaimer: string
}

export interface ForecastHistory {
  region_id: string
  model_version: string
  history: ForecastSummary[]
  evaluated: number
  hits: number
}

export interface MetricBlock {
  accuracy: number | null
  f1_macro: number | null
  f1_weighted: number | null
  precision_macro: number | null
  recall_macro: number | null
  roc_auc_macro: number | null
}

export interface ComparisonRow {
  key: string
  label: string
  family: string
  test_macro: number
  test_weighted: number
  val_weighted: number
  gap_val_macro: number
  overfitting: boolean
}

export interface ModelCard {
  model: string
  task: string
  label: string
  /** Date ranges per split. Older cards use train / validation / test, retrained ones training / validation / holdout. */
  training_period: Record<string, string>
  /** Exact rows behind each metric block (cards from 2026-12 on). */
  metric_rows?: { training?: string; validation?: string; test?: string }
  /** Retrained cards: what the "validation" block was scored on, e.g. the early-stopping window. */
  validation_rows?: string
  metrics: {
    training?: MetricBlock
    validation?: MetricBlock
    test_argmax?: MetricBlock
    test_served?: MetricBlock
    test_persistence?: MetricBlock
  }
  overfitting_gap_train_minus_val_f1_macro?: number | null
  comparison?: { rows: ComparisonRow[]; persistence: { test_macro: number; test_weighted: number } } | null
  notes: string[]
}

export interface ModelsResponse {
  active: {
    model: string
    model_version: string
    horizon_days: number
    features: string[]
    n_trees: number
    exported_at: string
    card: ModelCard
  }
  live_accuracy: { evaluated_forecasts: number; accuracy: number | null }
}

export const forecastApi = {
  async all(): Promise<ForecastList> {
    const { data } = await apiClient.get<ForecastList>('/ml/predict-all')
    return data
  },
  async region(regionId: string): Promise<ForecastDetail> {
    const { data } = await apiClient.get<ForecastDetail>(`/ml/predict/${encodeURIComponent(regionId)}`)
    return data
  },
  async history(regionId: string, limit = 30): Promise<ForecastHistory> {
    const { data } = await apiClient.get<ForecastHistory>(
      `/ml/predict/${encodeURIComponent(regionId)}/history`,
      { params: { limit } }
    )
    return data
  },
  async models(): Promise<ModelsResponse> {
    const { data } = await apiClient.get<ModelsResponse>('/ml/models')
    return data
  },
}
