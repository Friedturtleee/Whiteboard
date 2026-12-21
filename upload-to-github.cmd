@echo off
setlocal EnableDelayedExpansion
rem Commit all changes and push to GitHub (Friedturtleee/Whiteboard, current branch).
rem Double-click it, or run in PowerShell:  .\upload-to-github.cmd "commit message"
cd /d "%~dp0"

where git >nul 2>nul
if errorlevel 1 (
  echo [ERROR] git not found. Install Git for Windows: https://git-scm.com/download/win
  goto fail
)

rem Push the branch you are on (normally main), not a hard-coded one.
set "BRANCH="
for /f "delims=" %%b in ('git branch --show-current') do set "BRANCH=%%b"
if "!BRANCH!"=="" (
  echo [ERROR] Not on a branch ^(detached HEAD^). Check out a branch first.
  goto fail
)
echo Branch: !BRANCH!

rem git commit fails without an author; ask once and save it for this repository.
set "GIT_NAME="
set "GIT_EMAIL="
for /f "delims=" %%n in ('git config user.name 2^>nul') do set "GIT_NAME=%%n"
for /f "delims=" %%e in ('git config user.email 2^>nul') do set "GIT_EMAIL=%%e"
if "!GIT_NAME!"=="" (
  set /p "GIT_NAME=Commit author name (e.g. your GitHub username): "
  if "!GIT_NAME!"=="" goto fail
  git config user.name "!GIT_NAME!"
)
if "!GIT_EMAIL!"=="" (
  set /p "GIT_EMAIL=Commit author email (your GitHub email): "
  if "!GIT_EMAIL!"=="" goto fail
  git config user.email "!GIT_EMAIL!"
)

set "MSG=%~1"
if "!MSG!"=="" set "MSG=Update whiteboard"

rem Stage everything except the vendored node_modules folders.
git add -A -- . ":(exclude)node_modules" ":(exclude)server/node_modules"
if errorlevel 1 goto fail

git diff --cached --quiet
if errorlevel 1 (
  echo.
  echo Files in this commit:
  git diff --cached --stat
  git commit -m "!MSG!"
  if errorlevel 1 goto fail
) else (
  echo No new changes to commit.
)

rem Get changes made on GitHub first, then push.
rem --autostash keeps any unstaged node_modules line-ending noise out of the way.
echo.
echo Pulling latest changes from GitHub...
git pull --rebase --autostash origin "!BRANCH!"
if errorlevel 1 (
  git rebase --abort >nul 2>nul
  echo [ERROR] Your commit conflicts with changes on GitHub. Nothing was pushed;
  echo         your commit is still saved locally. Resolve the conflict, then run this again.
  goto fail
)

echo.
echo Pushing to GitHub...
git push -u origin "!BRANCH!"
if errorlevel 1 goto fail

echo.
echo Done. Latest commit:
git log --oneline -1
echo https://github.com/Friedturtleee/Whiteboard/commits/!BRANCH!
pause
exit /b 0

:fail
echo.
echo [ERROR] Upload failed. See the message above.
pause
exit /b 1
