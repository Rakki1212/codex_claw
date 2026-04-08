# AI 热点日报自动化

- 每天 11:00 运行一次，抓取最近 24 小时 AI 热点新闻。
- 结果会先写入飞书统一文档顶部，再发送飞书卡片消息到配置邮箱。
- 幂等控制依赖 `state/news_digest_state.json`，同一天默认只发一次。

## 文件

- `news_digest.py`：主脚本
- `run_daily_digest.sh`：launchd 调用入口
- `config.json`：当前实例配置
- `com.bytedance.ai-news-digest.plist`：LaunchAgent 模板

## 手动运行

```bash
python3 news_digest.py --config config.json --force
```

## 调度安装

```bash
mkdir -p ~/Library/LaunchAgents
cp com.bytedance.ai-news-digest.plist ~/Library/LaunchAgents/
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.bytedance.ai-news-digest.plist 2>/dev/null || true
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.bytedance.ai-news-digest.plist
launchctl enable gui/$(id -u)/com.bytedance.ai-news-digest
```
