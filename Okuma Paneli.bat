@echo off
chcp 65001 >nul
title Okuma Paneli
python "%~dp0panel\server.py" --telefon
if errorlevel 1 pause
