@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动极简反弹坦克 · 10 强 AI 竞技场...
start "" cmd /c "timeout /t 1 /nobreak >nul && start http://127.0.0.1:3456"
node server.mjs
pause
