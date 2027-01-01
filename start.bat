@echo off
chcp 65001 >nul
cd /d "D:\deepseek\chat-demo"

if not exist node_modules (
    echo 首次运行，正在安装依赖...
    call pnpm install
)

call pnpm dev -- --open
pause