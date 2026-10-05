# packages/ml-pipeline/serving/__init__.py
"""Serving: everything that takes a trained model to the website.

    export_model.py    CatBoost .cbm -> compact JSON artifact + model card in the backend
    live_features.py   latest feature row per district, built with the preprocess/ stages
    batch_predict.py   daily batch: features -> predictions -> gv_predictions table

Nothing here changes preprocess/ or training/. It calls their functions so the
served features are computed by exactly the same code the model was trained on.
"""
