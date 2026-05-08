@echo off
setlocal

set "SCRIPT_DIR=%~dp0"

if not exist "%SCRIPT_DIR%dist\cli.mjs" (
  echo dist\cli.mjs not found - running 'npm run build' first...
  pushd "%SCRIPT_DIR%"
  call npm run build
  set "BUILD_EXIT=%ERRORLEVEL%"
  popd
  if not "%BUILD_EXIT%"=="0" (
    echo.
    echo Build failed. Aborting.
    exit /b %BUILD_EXIT%
  )
)

node "%SCRIPT_DIR%dist\cli.mjs" %*
exit /b %ERRORLEVEL%
