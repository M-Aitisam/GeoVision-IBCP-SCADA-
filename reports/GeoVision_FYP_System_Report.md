# GeoVision IBCP-SCADA: Drought Monitoring and Forecasting for Pakistan

**Final Year Project: system report.** Covers the full system: what is built, the data it uses, the features, the machine-learning model, how it was trained and how accurate it is. Figures are as of December 2026.

## 1. The project in one page

**The problem.** Drought in Pakistan builds up slowly and affects farming, water supply and food security. Officials usually learn about it late, from field reports. Satellites see every district every few days, but raw satellite numbers are hard for a district officer to use.

**What we built.** A web system that:

1. **Collects satellite data every day** for all **119 districts** of Pakistan, automatically, from Google Earth Engine.
2. **Calculates a Drought Score (0–100)** for every district and every day, and turns it into a drought class: Normal, Watch, Moderate, Severe or Extreme.
3. **Forecasts the drought class 7 days ahead** for every district with a machine-learning model (CatBoost).
4. **Raises alerts** when a hazard (drought, heat stress, crop stress, flood) is detected or forecast.
5. **Shows everything on a dashboard**: maps, trends, forecasts and alerts. It has separate views for analysts, administrators and **field officers**, who see only their own districts and can file reports from the ground.
6. **Retrains the model every week** on the newest data. A new model replaces the old one only if it is proven better on data it has never seen.

**Key numbers.**

| What | Value |
|---|---|
| Districts covered | 119 (all provinces) |
| Years of data | 10 (December 2016 to November 2026) |
| Stored satellite observation rows | 685,390 |
| Inputs (features) the model uses | 47 |
| Forecast horizon | 7 days ahead |
| Live model | CatBoost, version `drought-catboost-v2-a4bf76ca` |
| Training accuracy | **76.8%** |
| Accuracy on an untouched test year | **77.2%** |
| Automated tests | 1,055 backend + 100 machine-learning, all passing |

## 2. System architecture: how the parts fit together

The system has five layers. Data flows from top to bottom.

| Layer | Technology | What it does |
|---|---|---|
| 1. Data collection | Google Earth Engine, run by GitHub Actions (daily, plus an hourly backfill job) | Downloads satellite measurements, averages them over each district, and stores one number per district per day |
| 2. Database | PostgreSQL on **Supabase** | Stores observations, drought scores, forecasts, alerts, users and reports. Row-level security is switched on and public access is locked |
| 3. Analysis and ML | Python (pandas, CatBoost) | Drought Score calculation, hazard scoring, the forecasting model and weekly retraining |
| 4. Backend API | **FastAPI** (Python), deployed on Vercel | About 120 secure web endpoints that the dashboard calls. Login with roles, audit logging |
| 5. Dashboard | **Next.js 14** + TypeScript + Tailwind | The website: national dashboard, GIS map, forecasts, alerts, admin panel and field-officer portal |

**Automatic daily and weekly jobs** (GitHub Actions):

| Job | When | What it does |
|---|---|---|
| Satellite ingestion | Daily, 02:30 UTC | Fetches the newest satellite data for all 119 districts |
| Backfill | Every hour | Fills in older missing dates, a piece at a time |
| Forecast | Daily, 05:30 UTC | Builds today's inputs and writes a 7-day forecast for every district |
| Retraining | Every Monday, 04:00 UTC, or the **Retrain** button | Trains a new model on the latest 10 years and swaps it in only if it passes every quality check |

**Why this design.**

* Heavy jobs run on GitHub Actions because the website runs on Vercel, where a request may only run for seconds. A backfill takes hours.
* The model is exported to a plain JSON file, and the backend runs it with a small pure-Python reader. The website therefore needs no heavy ML libraries, and the forecasts are exactly the same as in training (checked to 0.0000000000000002).

## 3. The satellite data

| Dataset (source) | What it measures | How often | Used for |
|---|---|---|---|
| MODIS MOD13Q1 (NASA) | **NDVI** and **EVI**: how green and healthy the vegetation is | Every 16 days, 250 m | Drought Score, crop stress, model inputs |
| MODIS MOD11A2 (NASA) | **Land surface temperature (LST)**, day and night | Every 8 days, 1 km | Drought Score, heat stress, model inputs |
| CHIRPS (UC Santa Barbara) | **Daily rainfall** | Daily, about 5 km | SPI-3 drought index, model inputs |
| Sentinel-1 (ESA) | Radar backscatter. It sees through clouds and shows **water on the ground** | Every 6–12 days | Flood mapping |
| Sentinel-2 (ESA) | High-resolution vegetation (NDVI, EVI) | Every 5 days, 10 m | Extra vegetation detail where available |
| Dynamic World (Google) | Land cover (crops, water, built-up) | Near daily | Land-use context |
| Copernicus DEM | Elevation | Static | Terrain context for floods |
| JRC Global Surface Water | Where water normally is | Static | Telling a flood from a normal river or lake |
| MODIS MOD16A2 | Evapotranspiration | Every 8 days | Water-stress context |

**History.**

* 2016–2023 is stored in an archive table, `gv_history_archive` (514,525 rows). Every year carries a checksum so nobody can change it unnoticed.
* 2024 onward comes from the live table (170,865 rows).
* MODIS vegetation and CHIRPS rainfall are almost 100% complete in every year.
* Sentinel-1 and Sentinel-2 history is patchy (mostly missing before 2024), so the model barely relies on them.

## 4. The Drought Score: how drought is measured

Every district gets a score from 0 to 100 every day. **A high score means healthy and wet; a low score means drought.**

**Drought Score = 0.4 × Vegetation (NDVI) + 0.4 × Rainfall (SPI-3) + 0.2 × Temperature (LST anomaly)**

| Part | Weight | What it means | Why it matters |
|---|---|---|---|
| NDVI (vegetation health) | 40% | Green, healthy crops give a high value | Drought shows up as browning vegetation |
| SPI-3 (Standardised Precipitation Index, 3 months) | 40% | Was the last 3 months' rainfall above or below normal for this place and season? | Lack of rain is the root cause of drought |
| LST anomaly (temperature) | 20% | Is the ground hotter than normal for this district and month? Reverse-scaled: hotter gives a lower score | Heat dries the soil and stresses crops |

Each part is first scaled to 0–100. "Normal" for each district and month is learned from 2016–2022 data only, so the score is never tuned using the years we test on.

**From score to class.**

| Score | Class | Meaning |
|---|---|---|
| 80–100 | **Normal** | No drought |
| 60–79 | **Watch** | Early signs, keep an eye on it |
| 40–59 | **Moderate** | Clear drought |
| 20–39 | **Severe** | Serious drought, action needed |
| below 20 | **Extreme** | Never occurs with this formula: the lowest possible score is 23 |

**How common each class is** (all 10 years): Moderate about 60% of days, Watch about a third, Severe about 4%, Normal only about 0.5%. This imbalance is the main reason the rare classes are hard to forecast (section 8).

**Satellite drift correction.** The MODIS Terra satellite's crossing time has slowly drifted. It now reads daytime temperature up to 4.9 °C cooler than it really was, and night temperature warmer. We correct this with a trailing one-year national average. Without the correction the system would think the country was getting cooler and wetter.

## 5. The features: what the model looks at

The model receives **47 inputs** (features) per district per day. They fall into nine groups.

| Group | Features | What they tell the model | Why useful |
|---|---|---|---|
| **Today's satellite values** | NDVI, EVI, day and night LST, rainfall, Sentinel-2 NDVI/EVI, radar VV/VH, water fraction | The current state of crops, heat and rain | The starting point: tomorrow looks a lot like today |
| **Calendar** | month, day of year, season | Time of year | Pakistan's drought follows the monsoon (Jul–Sep) and the Rabi/Kharif crop seasons |
| **Lags** (1, 7 and 14 days ago) | NDVI, LST, rainfall | What it was like recently | Shows whether things are getting better or worse |
| **Rolling averages** (7, 14 and 30 days) | NDVI, LST, rainfall | Smoothed recent trend | Removes day-to-day noise and cloud gaps |
| **Anomalies** | NDVI anomaly, LST anomaly, LST climate anomaly | How unusual today is compared with normal for this place and month | Drought means "worse than normal", not just "low" |
| **SPI-3** | 3-month rainfall index | Rain deficit or surplus over the season | One of the two strongest signals of drought |
| **Current drought state** | today's drought score and class; change over 7 and 14 days (score and SPI) | Where the district is now and how fast it is moving | Drought changes slowly, so today's class is a strong hint for next week |
| **Seasonal expectation** | normal score now, normal score in 7 days, expected seasonal change, today versus normal | What normally happens next at this time of year | Lets the model expect seasonal recovery or decline (for example, the monsoon arriving) |
| **Rainfall outlook** | normal rain in the coming week, carry-over of recent rain | Rain expected from climate, and moisture already in the ground | Rain before a dry spell delays drought |

**Which features matter most** (CatBoost importance out of 100, averaged over three walk-forward models trained with the live model's settings):

| Rank | Feature | Importance |
|---|---|---|
| 1 | SPI-3 (3-month rainfall) | 13.6 |
| 2 | Today's drought score | 11.2 |
| 3 | Day of year | 8.4 |
| 4 | Expected seasonal change in the score | 5.9 |
| 5 | Today's score versus normal | 5.9 |
| 6 | Normal rain in the coming week | 4.9 |
| 7 | 7-day rainfall average | 3.6 |
| 8 | EVI (vegetation) | 3.4 |

This matches common sense. Rainfall and the current drought state matter most, then the season. The Sentinel features matter least (under 0.01), because they are missing most of the time.

**Data quality rules.**

* A missing value is never made up. Gaps stay empty, and the model handles missing values natively.
* Extreme outliers are clipped to the 1%–99% range learned from training years only.
* No feature ever reads a future date. We proved this by cutting the data at a past date, rebuilding every feature, and getting bit-identical results.

## 6. The machine-learning model

**Model used: CatBoost**, a gradient-boosted decision-tree classifier made by Yandex.

**How it works, in simple words.** The model builds hundreds of small decision trees one after another. Each tree asks yes/no questions, such as "is SPI-3 below −0.5?" or "is it July?". Each new tree fixes the mistakes of the trees before it. The live model has **925 trees**. For every district it outputs a probability for each class (for example "Moderate 70%, Severe 20%, Watch 10%"), and the highest one is the forecast.

**Why CatBoost.** We compared ten model types on the same data and splits:

* **Boosted trees:** CatBoost, XGBoost, LightGBM.
* **Forests:** Random Forest, ExtraTrees.
* **Deep learning:** LSTM, GRU, TabNet, 1D CNN, TCN.

CatBoost was chosen because it had the best validation score among the models that did not overfit (train-minus-validation gap under 0.10). Its other strengths:

* It handles **missing values** natively, which matters with cloudy satellite data.
* It resists overfitting on small and imbalanced classes.
* It is fast enough to run in the website with no GPU: a few milliseconds for all 119 districts.

**What it predicts.** The drought class of each district **7 days from today**.

**Two adjustments on top of the raw model.**

1. **Class weights (balanced).** Normal is only 0.5% of days, so the model is told that missing a rare-class day counts more. Without this it would never predict Normal.
2. **Persistence blend (20%).** The final probability is 80% model and 20% "same as today". This steadies the forecast, because drought rarely jumps class in a week.

## 7. How the model is trained

**Step 1: get 10 years of data.** The rolling window is the 10 years before the training date. For the live model that is 3 Dec 2016 to Sep 2026: 119 districts, about 421,000 labelled district-days.

**Step 2: split by time, never randomly.** Shuffling would let the model "see the future". So we split by date:

| Part | Dates | Rows | Used for |
|---|---|---|---|
| **Training** | 3 Dec 2016 – 16 Sep 2024 | 335,100 | The model learns from these |
| **Validation** | 24 Sep 2024 – 16 Sep 2025 | 42,530 | Choosing when to stop training and tuning the decision rule |
| **Test (held back)** | 24 Sep 2025 – 23 Sep 2026 | 43,320 | Final exam only. Never used to make any choice |

A **7-day gap (embargo)** separates each part, so no answer from one part leaks into the next. The label is next week's class.

**Step 3: train with early stopping.**

* Settings: up to 3,000 trees, depth 6, learning rate 0.03, L2 regularisation 3, balanced class weights, seed 42.
* After each tree, the validation score is checked. Training stops when 100 trees in a row give no improvement. That happened at tree 925.
* This stops the model from memorising the training data (overfitting).

**Step 4: choose the settings fairly.** The settings were chosen by **walk-forward validation**: train up to 2022 and test on 2022-23, then up to 2023 and test on 2023-24, then up to 2024 and test on 2024-25. We picked the settings with the best average.

**Step 5: export and serve.**

* The trained trees are saved as a JSON file in the backend.
* Every day the forecast job builds each district's 47 inputs from the database, runs the model, and stores the forecasts in the `gv_predictions` table.
* The dashboard shows them.

**Step 6: retrain safely every week.** Every Monday the system retrains on the newest 10 years and tests the new model against the live one on the newest held-back year. It is swapped in only if **all** of these hold:

* its macro F1 is at least the live model's, and better than simply predicting "no change";
* Normal and Severe precision are not lower (it must not raise more false alarms);
* Watch and Moderate F1 are no more than 0.02 lower.

The old model is kept as a backup, so rollback takes one copy command.

## 8. Accuracy results, and why they are what they are

### 8.1 Overall accuracy

| Data | Dates | Rows | **Accuracy** | Macro F1 | "No change" baseline accuracy |
|---|---|---|---|---|---|
| **Training** | Dec 2016 – Sep 2024 | 335,100 | **76.8%** | 0.643 | 74.9% |
| **Validation** | Sep 2024 – Sep 2025 | 42,530 | **72.1%** | 0.636 | 73.2% |
| **Test (never seen)** | Sep 2025 – Sep 2026 | 43,320 | **77.2%** | 0.499 | 75.9% |

Test-year weighted F1 is 0.778.

**What these words mean.**

* **Accuracy**: the share of forecasts that were exactly right. 77.2% means about 3 out of 4 district forecasts were exactly right.
* **Macro F1**: the average quality over the four classes, counting each class equally. It drops when a rare class is predicted badly, even if overall accuracy is high.
* **"No change" baseline**: simply say "next week's class = this week's class". Any useful model must beat this.

**How to read the results.**

1. **No overfitting.** Training accuracy (76.8%) and test accuracy (77.2%) are almost the same, so the model has learned general patterns, not memorised the past.
2. **It beats the baseline** on training (+1.9 points) and on the test year (+1.3 points). The validation year was about 1 point behind on accuracy, though slightly ahead on macro F1. Drought changes slowly, so "no change" is a strong baseline. The model's real value is spotting the weeks when the class **does** change.
3. **Macro F1 fell on the test year (0.636 to 0.499)** because the test year had almost no Normal days (41 of 43,320) and few Severe days (1.3%, against about 4–5% normally). With so few examples, a few mistakes drag the rare-class score down. This is a property of that year, not a broken model.

### 8.2 Accuracy per drought class (test year)

| Class | Days in test year (support) | Precision: forecasts that were right | Recall: real days found | F1 |
|---|---|---|---|---|
| Normal | 41 | 3.9% | 24.4% | 0.07 |
| Watch | 20,499 | 78.2% | 80.3% | 0.79 |
| Moderate | 22,222 | 80.8% | 74.8% | 0.78 |
| Severe | 558 | 25.0% | 63.8% | 0.36 |
| Extreme | 0 | – | – | cannot occur |

**Why each class scores as it does.**

* **Watch and Moderate (about 80%) are good**, because they are common: thousands of examples to learn from.
* **Severe finds 64% of real Severe days but only 1 in 4 Severe forecasts is right.** The class weights make the model cautious: it would rather warn too early than miss a severe drought. For a warning system, a missed Severe drought is worse than a false alarm. Most of its mistakes are Moderate days near the 40-point border.
* **Normal is the hardest.** It is only 0.5% of days and lasts about 6 days on average before turning back. In the test year there were just 41 such days, too few to forecast reliably or even to measure reliably.
* **Almost every mistake is between neighbouring classes** (for example Watch versus Moderate). The model is almost never wildly wrong (Normal versus Severe).

![Confusion matrices](D:/IBCP-SCADA/packages/ml-pipeline/docs/investigation_2026_12/confusion_holdout.png)

*Test-year confusion matrices. Rows are the real class, columns the forecast; percentages are shares of each real class. The second panel, "production a4bf76ca", is the live model. The first panel is the improved candidate (section 9), and "no change" is the baseline.*

### 8.3 Accuracy by district and province (test year)

* **Average district accuracy: 77.2%** (median 77.5%).
* 36 of 119 districts are at or above 80%; 15 are below 70%.
* **Best districts:** Badin (90.1%), Tank (89.9%), Tharparkar (89.0%), Sanghar (88.8%), Nawabshah (88.5%).
* **Hardest districts:** Killa Abdullah (61.1%), Mansehra (63.3%), Nasirabad (63.6%), Jhal Magsi (66.3%), Larkana (68.5%).

| Province | Districts | Average accuracy |
|---|---|---|
| Sindh | 21 | 80.3% |
| North-West Frontier (KP) | 24 | 79.0% |
| Punjab | 34 | 77.9% |
| FATA | 13 | 77.0% |
| Islamabad | 1 | 76.7% |
| Balochistan | 26 | 72.4% |

Balochistan is hardest. It is arid and mountainous with sparse vegetation, so small NDVI changes move its score a lot. **No district was removed** to make the numbers look better.

**Does it work on districts it was never trained on?** We trained the model on four-fifths of the districts and tested it on the other fifth, with the improved configuration of section 9 on the 2024-25 year. Macro F1 was 0.674 against 0.676 when trained on all districts: almost no difference. The model learned how drought responds to rain, vegetation and heat, not facts about particular districts.

### 8.4 Monthly accuracy

![Accuracy by month](D:/IBCP-SCADA/packages/ml-pipeline/docs/investigation_2026_12/temporal_holdout.png)

*Accuracy and macro F1 per month of the test year. The orange line is the live model (a4bf76ca); blue is the improved candidate (section 9); green is the previous model; grey is the "no change" baseline. Monthly scores rise and fall with how many rare-class days a month contains. The improved model beats the live model on accuracy in 9 of 13 months.*

## 9. Improvement research (December 2026)

We ran a full investigation into why the rare classes score low, and how to fix it.

* **No data leakage** was found: duplicates, label checks, future-data tests and fitted-statistics checks all passed.
* **Root cause.** Rare classes plus year-to-year label shift (some years have 20 times more Normal days than others), and the class weights pushing the model to over-forecast Normal.
* **The improved model** predicts the drought **score** (regression) instead of the class, then reads the class from the score. It needs no class weights. We tested 19 versions on three past years.

**Result on the untouched test year:**

| | Live model | Improved model |
|---|---|---|
| Accuracy | 77.2% | **81.5%** |
| Macro F1 | 0.499 | **0.538** |
| Severe forecasts that were right | 25% | **50%** |
| False Normal alarms | 246 | **88** |

**It was not switched on.** Before testing, we wrote down the rules a new model must pass. It failed one: Normal precision (2 of 90 right, against 10 of 256). That difference rests on only 41 days and is not statistically meaningful, but we kept the rule as written. Changing rules after seeing the result would be cheating.

The weekly retraining now applies the same rules, so a model can never be switched on by overall score alone. The full technical report is `MODEL_INVESTIGATION_2026_12.md`.

## 10. Other modules of the system

| Module | What it does | Status |
|---|---|---|
| **GeoVision dashboard and GIS map** | National map of all 119 districts coloured by drought class or hazard. Trends, risk index, reports. A 3D district map with correct legends | Working, live data |
| **Drought scores** | Daily Drought Score and class for every district | Working |
| **Drought forecast** (`/predictions`, `/forecast`) | 7-day forecast per district, with class probabilities and the model card (accuracy, training dates) | Working |
| **Hazard intelligence and alerts** | A nightly job scores drought, heat stress, crop stress, flood, the drought forecast and multi-hazard. It opens alerts, events and hotspots. Stale data never raises an alert | Working |
| **Flood extent** | Sentinel-1 radar before and during a flood, compared inside Earth Engine to map new water | Working |
| **Field officer portal** (`/officer`) | Officers see only their assigned districts (up to 20) and file observations and incident reports with up to 5 photos. A **confirmed** high or critical report raises an alert | Working |
| **Admin panel** | Users and roles, audit logs, data quality, system health, model performance (training, evaluation, features, versions, the Retrain button), field reports, settings | Working |
| **Security** | Roles (viewer/user, operator, field officer, admin), refresh tokens, captcha, password reset, row-level security in Supabase, every change written to the audit log | Working |
| **Flood SCADA (barrage gates)** | API design for gate control | **Interface only**: not connected to hardware; returns placeholder data and says so |
| **Soil monitoring** | Salinity and pump control | **Interface only**: placeholder data, clearly labelled |

**Honesty rule built into the system.** When data is missing, the dashboard shows "no data" or "insufficient data". It never fills in invented numbers.

## 11. Testing and quality

| Part | Tests | Result |
|---|---|---|
| Backend (API, security, drought maths, forecasts, alerts) | 1,055 | All pass |
| Machine-learning pipeline (features, training, no-future-data, retraining gate) | 100 | All pass (5 skipped: optional deep-learning library or a local file not installed) |
| Dashboard | TypeScript type check + 74 unit tests | All pass |

**Special ML checks.**

* The backend's model reader gives the same answers as the training code to 16 decimal places.
* Features never read future dates (the truncation test).
* The retraining gate is tested so that it never promotes a worse model, or one that raises more false alarms.

## 12. Limitations, and future work

1. **Rare classes.** Normal (0.5% of days) cannot yet be forecast reliably, and Extreme cannot occur with the current formula. More years of data will help.
2. **Satellite data delay.** The rainfall product (CHIRPS) arrives weeks late, so the newest complete inputs can be about two months old. A faster rainfall source would make forecasts more current.
3. **Sentinel-1 and Sentinel-2 history is patchy.** Better history would add field-level detail.
4. **Flood SCADA and soil modules** are interfaces only. They need hardware (PLCs, sensors) to go live.
5. **Future work:** a mobile app for field officers (the API is ready), forecasts further ahead (14–30 days), and adding soil-moisture and evapotranspiration data to the model.

## 13. Likely viva questions, with short answers

**Q: Why not just use accuracy?**
Because Moderate and Watch are 95% of days, a model could score high accuracy while never predicting drought correctly. Macro F1 treats every class equally, so it exposes weak rare classes.

**Q: Is 77% good?**
It beats the "no change" baseline (75.9%) on unseen data, and training and test accuracy match, so there is no overfitting. Forecasting a slow-moving variable is hard to beat by a big margin. The useful part is spotting changes early, which the baseline never does.

**Q: How do you know there is no data leakage?**
The split is by time with a 7-day gap; "normal" values are fitted on 2016–2022 only; and a truncation test rebuilds all features from cut-off data and gets identical values. The test year was never used for any choice.

**Q: Why CatBoost and not deep learning (LSTM)?**
We tried LSTM, GRU, CNN, TCN and TabNet alongside the tree models. CatBoost had the best validation score among the models that did not overfit. It also handles missing satellite values natively and runs without a GPU.

**Q: What happens if a new model is worse?**
The weekly job tests it on the newest unseen year and keeps the old model unless the new one passes every rule. The previous model is always kept for one-step rollback.

**Q: Why is Severe precision only 25%?**
The model is tuned to catch Severe drought early (64% of real Severe days found). For an early-warning system, a false alarm is cheaper than a missed disaster. Our improved model doubles precision to 50% (section 9).
