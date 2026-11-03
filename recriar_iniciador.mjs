import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const batContent = `@echo off
title Painel Shopee BRK
echo ===================================================
echo   INICIANDO PAINEL LOCAL SHOPEE AUTOMATION
echo ===================================================
echo.

set PROJECT_DIR=C:\\Users\\thalgy lino\\.gemini\\antigravity-ide\\scratch\\shopee-automation
if not exist "%PROJECT_DIR%" (
  set PROJECT_DIR=C:\\Users\\marke\\.gemini\\antigravity-ide\\scratch\\shopee-automation
)

if not exist "%PROJECT_DIR%" (
  echo [ERRO] Pasta do projeto nao encontrada!
  echo Caminho procurado: %PROJECT_DIR%
  pause
  exit /b 1
)

cd /d "%PROJECT_DIR%"

echo Verificando Node.js...
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERRO] Node.js nao esta instalado ou nao esta no PATH do Windows.
  pause
  exit /b 1
)

echo Sincronizando e atualizando codigos do sistema...
node patch_all.mjs >nul 2>nul

echo Iniciando servidor em http://localhost:3000...
echo.
start "" "http://localhost:3000"
node agent2-enricher/server.mjs
pause
`;

const targets = [
  'C:\\Users\\thalgy lino\\Desktop\\INICIAR_PAINEL_LOCAL.bat',
  'C:\\Users\\thalgy lino\\Downloads\\INICIAR_PAINEL_LOCAL.bat'
];

targets.forEach(t => {
  try {
    fs.writeFileSync(t, batContent, 'utf8');
    console.log('Gravado em:', t);
  } catch (e) {
    console.log('Erro ao gravar em', t, e.message);
  }
});
