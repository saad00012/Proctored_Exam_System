@echo off
cd /d "C:\Users\Admin\Desktop\Major Projects\Proctored Exam app"
echo ========================================================
echo  Deploying Backend & Dashboard Maintenance Mode
echo ========================================================
echo.
echo [1/3] Adding Backend and Dashboard changes only...
git add backend/ dashboard/
git status -s
echo.
echo [2/3] Committing changes...
git commit -m "feat: backend and dashboard maintenance mode with super admin bypass"
echo.
echo [3/3] Pushing to GitHub (triggers Render backend deploy)...
git push origin main
echo.
echo ========================================================
echo  Backend successfully triggered on Render!
echo ========================================================
echo.
echo Building Dashboard for production...
cd dashboard
call npm run build
echo.
echo ========================================================
echo  Done! Android was untouched.
echo ========================================================
pause
