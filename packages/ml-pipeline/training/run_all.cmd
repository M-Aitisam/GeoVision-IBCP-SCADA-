@echo off
rem packages/ml-pipeline/training/run_all.cmd
rem Full after-fix pipeline on Windows (~8-10 h on 8 CPU cores):
rem   preprocessing -> leakage audit -> baseline models (original params)
rem   -> Optuna tuning (validation only) -> final models (3 seeds)
rem   -> forward-chaining CV (XGBoost) -> diagnosis + final report
rem   -> forward-chaining CV (LSTM/GRU) -> report regenerated with it.
rem Logs: results\after_fix\logs\. Status: results\after_fix\logs\run_all.status
rem   training\run_all.cmd                    full run
rem   training\run_all.cmd --skip-preprocess  reuse Data\processed
cd /d "%~dp0.."
set LOGS=results\after_fix\logs
if not exist %LOGS% mkdir %LOGS%
set PY=.venv\Scripts\python.exe
if not exist %PY% set PY=python
echo RUNNING > %LOGS%\run_all.status

if not "%1"=="--skip-preprocess" call :step preprocess  -m preprocess.run || goto :eof
call :step leakage_audit   -m training.leakage_audit || goto :eof
call :step xgboost_baseline -m training.train_xgboost --params baseline --name xgboost_baseline || goto :eof
call :step lstm_baseline   -m training.train_lstm --params baseline --name lstm_baseline || goto :eof
call :step gru_baseline    -m training.train_gru --params baseline --name gru_baseline || goto :eof
call :step tune_xgboost    -m training.tune xgboost --trials 50 || goto :eof
call :step tune_lstm       -m training.tune lstm --trials 20 || goto :eof
call :step tune_gru        -m training.tune gru --trials 12 || goto :eof
call :step xgboost         -m training.train_xgboost --seeds 42 43 44 || goto :eof
call :step lstm            -m training.train_lstm --seeds 42 43 44 || goto :eof
call :step gru             -m training.train_gru --seeds 42 43 44 || goto :eof
call :step cv_xgboost      -m training.cv --models xgboost || goto :eof
call :step diagnose        -m training.diagnose || goto :eof
call :step final_report    -m training.final_report || goto :eof
call :step cv_recurrent    -m training.cv --models lstm gru || goto :eof
call :step final_report2   -m training.final_report || goto :eof
echo ALL DONE > %LOGS%\run_all.status
goto :eof

:step
set NAME=%1
shift
echo %date% %time% START %NAME% >> %LOGS%\run_all.progress
%PY% %1 %2 %3 %4 %5 %6 %7 %8 %9 > %LOGS%\%NAME%.log 2>&1
if errorlevel 1 (
  echo FAILED at %NAME% > %LOGS%\run_all.status
  echo %date% %time% FAILED %NAME% >> %LOGS%\run_all.progress
  exit /b 1
)
echo %date% %time% DONE %NAME% >> %LOGS%\run_all.progress
exit /b 0
