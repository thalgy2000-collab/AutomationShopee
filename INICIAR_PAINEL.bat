@echo off
chcp 65001 >nul
title Painel Local Shopee Automation (Porta 3000)
cd /d "%~dp0"
echo ===================================================
echo   INICIANDO PAINEL LOCAL SHOPEE AUTOMATION
echo   Link: http://localhost:3000/painel.html
echo ===================================================
echo.
echo Abrindo navegador em http://localhost:3000/painel.html...
start http://localhost:3000/painel.html
echo Servidor iniciado na porta 3000. Nao feche esta janela!
echo.
node agent2-enricher/server.mjs
pause
