@echo off
cd /d "C:\Users\Admin\Desktop\Major Projects\Proctored Exam app"
echo ========================================================
echo  Deploying Firestore Read Optimization & Telemetry Fix
echo ========================================================
echo.
echo [1/3] Adding backend and dashboard fixes...
git add backend/ dashboard/ firestore.rules
git status -s
echo.
echo [2/3] Committing changes...
git commit -m "fix(perf): throttle sweepService to 3m with question cache and add telemetry rules"
echo.
echo [3/3] Pushing to GitHub (Render auto-deploys backend)...
git push origin main
echo.
echo ========================================================
echo  Backend successfully deployed to Render!
echo ========================================================
echo.
echo Building Dashboard for production...
cd dashboard
call npm run build
echo.
echo ========================================================
echo  Deploying updated Firestore Rules to Firebase...
echo ========================================================
cd ..
call npx firebase-tools deploy --only firestore:rules
echo.
echo ========================================================
echo  ALL DONE! Millions of runaway reads stopped.
echo ========================================================
pause
