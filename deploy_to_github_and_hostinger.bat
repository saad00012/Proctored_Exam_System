@echo off
setlocal enabledelayedexpansion
title Deploy to GitHub and Hostinger Package

cd /d "C:\Users\Admin\Desktop\Major Projects\Proctored Exam app"

echo ===============================================================================
echo        PROCTORED EXAM SYSTEM: DEPLOY TO GITHUB ^& HOSTINGER
echo ===============================================================================
echo.

:: 1. GIT CHECKOUT / STATUS
echo [STEP 1/4] Checking Git Status and Staging Code...
git add .
git status -s
echo.

:: 2. COMMIT AND PUSH TO GITHUB
echo [STEP 2/4] Committing and Pushing to GitHub (origin main)...
git commit -m "feat(deploy): update maintenance mode, read optimization and hostinger build"
git push origin main
if %ERRORLEVEL% EQU 0 (
    echo [OK] Successfully pushed to GitHub! (Render backend auto-deploy triggered).
) else (
    echo [WARNING] Git push encountered an issue. Check your git credentials or network.
)
echo.

:: 3. BUILD PRODUCTION DASHBOARD FOR HOSTINGER
echo [STEP 3/4] Building Production Web Dashboard (Vite)...
cd dashboard
call npm run build
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Dashboard build failed! Please check Vite build errors above.
    pause
    exit /b %ERRORLEVEL%
)
cd ..
echo [OK] Dashboard production build finished successfully in 'dashboard\dist'.
echo.

:: 4. CREATE HOSTINGER ZIP PACKAGE
echo [STEP 4/4] Creating ZIP package for Hostinger File Manager...
set ZIP_FILE="C:\Users\Admin\Desktop\Major Projects\Proctored Exam app\hostinger_dashboard_deploy.zip"

if exist %ZIP_FILE% del /f /q %ZIP_FILE%

powershell -NoProfile -Command "Compress-Archive -Path 'dashboard\dist\*', 'dashboard\dist\.htaccess' -DestinationPath 'hostinger_dashboard_deploy.zip' -Force"

if exist "hostinger_dashboard_deploy.zip" (
    echo.
    echo ===============================================================================
    echo                       DEPLOYMENT PACKAGE READY!
    echo ===============================================================================
    echo.
    echo 1. GITHUB ^& BACKEND:
    echo    - Pushed to: https://github.com/saad00012/Proctored_Exam_System.git
    echo    - Backend: Render is automatically building and deploying new commits.
    echo.
    echo 2. HOSTINGER WEB DASHBOARD:
    echo    - Prepared Zip: hostinger_dashboard_deploy.zip
    echo    - Location: C:\Users\Admin\Desktop\Major Projects\Proctored Exam app\hostinger_dashboard_deploy.zip
    echo.
    echo    EASY HOSTINGER UPLOAD STEPS:
    echo      a) Log in to Hostinger hPanel ^(https://hpanel.hostinger.com^).
    echo      b) Go to Websites -^> Manage -^> File Manager.
    echo      c) Open the 'public_html' folder ^(or subdomain folder e.g. exam.dnyanshree.edu.in^).
    echo      d) Click Upload -^> Select 'hostinger_dashboard_deploy.zip'.
    echo      e) Right-click 'hostinger_dashboard_deploy.zip' and select 'Extract Here'.
    echo.
    echo ===============================================================================
) else (
    echo [WARNING] Could not create zip archive automatically. You can upload the contents of 'dashboard\dist' folder manually.
)

pause
