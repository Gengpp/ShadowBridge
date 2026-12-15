@echo off
chcp 65001 >nul
taskkill /F /IM ShadowBridge.exe >nul 2>&1
taskkill /F /IM mihomo.exe >nul 2>&1
echo [ShadowBridge] 已停止 Windows 端 ShadowBridge 进程
