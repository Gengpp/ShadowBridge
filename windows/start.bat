@echo off
chcp 65001 >nul
cd /d "%~dp0.."
if exist "%~dp0..\ShadowBridge.exe" (
  start "" "%~dp0..\ShadowBridge.exe"
  echo [ShadowBridge] 已启动桌面客户端 ShadowBridge.exe
) else (
  echo [ShadowBridge] 以命令行模式启动控制台 http://127.0.0.1:17899 ...
  node "%~dp0..\server\server.mjs"
)
