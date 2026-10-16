# VCI experiment (4 Oct 2026)

Runs with the VCI drought label (`python -m preprocess.run --vci`), stopped when VCI
was switched off for the presentation. The XGBoost results are complete (test macro F1 0.450,
weighted 0.571, persistence accuracy 0.54); the LSTM/GRU runs were interrupted.
`lstm_metrics.json` here is the pre-VCI full LSTM run.
