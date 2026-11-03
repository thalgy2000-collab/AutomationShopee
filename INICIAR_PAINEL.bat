@echo off
title Painel Local Shopee Automation (Porta 3000)
echo ===================================================
echo   INICIANDO PAINEL LOCAL SHOPEE AUTOMATION
echo   Link: http://localhost:3000
echo ===================================================
echo.
cd /d "C:\Users\thalgy lino\.gemini\antigravity-ide\scratch\shopee-automation"
echo Abrindo navegador em http://localhost:3000...
start http://localhost:3000
echo Servidor iniciado na porta 3000. Nao feche esta janela!
echo.
node agent2-enricher/server.mjs
pause
