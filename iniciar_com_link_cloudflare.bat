@echo off
title Central de Automacao Shopee - Servidor + Cloudflare Tunnel
cd /d "%~dp0"
if "%PANEL_TOKEN%"=="" (
  findstr /B /R "PANEL_TOKEN=..*" ".env" >nul 2>&1
  if errorlevel 1 (
    echo [ERRO DE SEGURANCA] PANEL_TOKEN nao definido no ambiente nem no arquivo .env!
    echo Defina PANEL_TOKEN no arquivo .env antes de iniciar o tunel publico.
    exit /b 1
  )
)
echo =============================================================
echo   Iniciando Central Shopee com Link Cloudflare (Sem Limite)
echo =============================================================
node cloudflare_tunnel.mjs
pause
