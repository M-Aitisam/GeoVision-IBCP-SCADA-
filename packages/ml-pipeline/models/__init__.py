# packages/ml-pipeline/models/__init__.py
"""Model definitions for the drought forecast.

Only architectures and constructors live here. Training loops are in
training/, and saved models go to models/trained/.

    xgboost_model  gradient-boosted trees on one day's features (baseline)
    lstm_model     2-layer LSTM over a 30-day window (primary deep model)
    gru_model      2-layer GRU over the same window (lighter alternative)
    ensemble       probability average of the trained models
"""
