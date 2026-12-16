@echo off
chcp 65001 >nul
cd /d "%~dp0agent3-rpa-magis5"
echo ========================================================
echo   ABRINDO NAVEGADOR DA AUTOMACAO MAGIS5 PARA LOGIN
echo ========================================================
node src/login.mjs
echo.
pause
