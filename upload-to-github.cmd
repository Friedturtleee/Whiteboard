@echo off
setlocal EnableDelayedExpansion
rem Commit all changes and push them to GitHub (the branch you are on, normally main).
rem Double-click it, or run in PowerShell:  .\upload-to-github.cmd "commit message"
cd /d "%~dp0"
title CP Whiteboard - upload to GitHub

rem Never open git's page viewer or a text editor. A long file list used to open the viewer,
rem which waits for the Q key, so the commit and the push after it never ran.
set "GIT_PAGER=cat"
set "GIT_EDITOR=true"

where git >nul 2>nul
if errorlevel 1 (
  echo [ERROR] git not found. Install Git for Windows: https://git-scm.com/download/win
  goto fail
)

set "BRANCH="
for /f "delims=" %%b in ('git branch --show-current') do set "BRANCH=%%b"
if "!BRANCH!"=="" (
  echo [ERROR] Not on a branch ^(detached HEAD^). Check out a branch first.
  goto fail
)

if exist ".git\index.lock" (
  echo [ERROR] Another git program is using this folder, or one was closed halfway.
  echo         Close other git windows and run this again. If the message stays,
  echo         delete the file .git\index.lock
  goto fail
)

rem After a merge with conflicts the files hold both versions, and adding them would call that solved.
set "UNMERGED="
for /f "delims=" %%f in ('git diff --name-only --diff-filter=U') do set "UNMERGED=1"
if defined UNMERGED (
  echo [ERROR] A merge is not finished. These files changed on both sides:
  git diff --name-only --diff-filter=U
  echo         Open each file in VS Code, keep what is right, save it and press + ^(stage^).
  echo         Then run this again. To go back to before the merge:  git merge --abort
  goto fail
)
git grep -l -E "^(<<<<<<<|>>>>>>>) " -- . ":(exclude)node_modules" ":(exclude)server/node_modules"
if not errorlevel 1 (
  echo [ERROR] The files above still contain both versions of a merge conflict.
  echo         Open them, remove the lines with ^<^<^<^<^<^<^<, ======= and ^>^>^>^>^>^>^>, and run this again.
  goto fail
)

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

rem A file added to js\ has to be listed in index.html; this updates the list (skipped without Node.js).
where node >nul 2>nul
if not errorlevel 1 node tools\module-list.mjs >nul 2>nul

echo.
echo [1/3] Commit on branch !BRANCH!
rem Everything except the vendored node_modules folders.
git -c core.safecrlf=false add -A -- . ":(exclude)node_modules" ":(exclude)server/node_modules"
if errorlevel 1 goto fail
git diff --cached --quiet
if errorlevel 1 (
  git diff --cached --shortstat
  git commit --quiet -m "!MSG!"
  if errorlevel 1 (
    echo [ERROR] The commit failed. Nothing was pushed.
    goto fail
  )
  echo  Committed.
) else (
  echo  No new changes to commit.
)

echo.
echo [2/3] Get changes from GitHub
git fetch --quiet origin
if errorlevel 1 (
  echo [ERROR] Cannot reach GitHub. Check the network and your GitHub sign-in.
  echo         The commit is saved on this computer; run this again to push it.
  goto fail
)
git rev-parse --verify --quiet "refs/remotes/origin/!BRANCH!" >nul
if errorlevel 1 goto push
git merge-base --is-ancestor "origin/!BRANCH!" HEAD
if not errorlevel 1 (
  echo  Nothing new there.
  goto push
)
rem --autostash keeps unstaged node_modules line-ending noise out of the way.
git rebase --quiet --autostash "origin/!BRANCH!"
if errorlevel 1 (
  git rebase --abort >nul 2>nul
  echo [ERROR] Your changes conflict with changes on GitHub. Nothing was pushed;
  echo         the commit is saved on this computer.
  goto fail
)
echo  Added the changes from GitHub.

:push
echo.
echo [3/3] Push to GitHub ^(if a sign-in window opens, sign in there^)
git push --quiet -u origin "!BRANCH!"
if errorlevel 1 (
  echo [ERROR] The push failed. The commit is saved on this computer; run this again to push it.
  goto fail
)

echo.
echo ==================================================
echo  DONE. Your changes are on GitHub:
git log --oneline -1
echo  https://github.com/Friedturtleee/Whiteboard/commits/!BRANCH!
echo ==================================================
pause
exit /b 0

:fail
echo.
echo ==================================================
echo  NOT UPLOADED. See the message above.
echo ==================================================
pause
exit /b 1
