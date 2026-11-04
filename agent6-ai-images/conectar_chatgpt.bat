@echo off
setlocal
title Conectar ChatGPT - Leonardo Da Vinci (Agente 6)
echo =============================================================
echo   CONECTAR CHATGPT (Leonardo Da Vinci - Agente 6)
echo =============================================================
echo.

set "PROFILE_DIR=%~dp0.chatgpt_profile"
set "CHROME="
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" set "CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" set "CHROME=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "CHROME=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"

echo Perfil: %PROFILE_DIR%
echo Chrome: %CHROME%
echo.

if not defined CHROME (
    echo [ERRO] Google Chrome nao encontrado nos locais padrao.
    pause
    exit /b 1
)

echo Abrindo uma janela NOVA e SEPARADA do Chrome. Procure-a na barra de tarefas.
echo Faca login no ChatGPT nela, depois feche a janela.
echo.
"%CHROME%" --user-data-dir="%PROFILE_DIR%" --no-first-run --new-window "https://chatgpt.com"
echo.
echo Janela fechada (codigo %ERRORLEVEL%). Sessao salva no perfil do robo.
pause
