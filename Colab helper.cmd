@echo off
title Lyrics Video - Colab helper
cd /d "%~dp0"
node --no-warnings --env-file=apps\frontend\.env.local apps\renderer\colab\helper.mjs
pause
