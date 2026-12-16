@echo off
chcp 65001 >nul
title Login Shopee Seller Center - BRK
if exist "%~dp0agent5-shopee-attributes\src\login.mjs" (
  cd /d "%~dp0"
) else (
  cd /d "c:\Users\thalgy lino\.gemini\antigravity-ide\scratch\shopee-automation"
)

set "NODE_BIN=node"
where node >nul 2>&1
if errorlevel 1 (
  if exist "C:\Program Files\nodejs\node.exe" (
    set "NODE_BIN=C:\Program Files\nodejs\node.exe"
  ) else (
    echo [ERRO] Node.js nao encontrado no sistema.
    echo.
    pause
    exit /b 1
  )
)

echo ========================================================
echo   ABRINDO NAVEGADOR DA AUTOMACAO SHOPEE PARA LOGIN
echo ========================================================
echo.
echo Aguarde o navegador abrir, faca o login / 2FA na Shopee
echo e espere a confirmacao automatica antes de fechar.
echo.
"%NODE_BIN%" agent5-shopee-attributes/src/login.mjs
echo.
echo Processo encerrado. Se o login foi concluido, ja pode fechar esta janela.
pause
