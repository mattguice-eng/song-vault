import { Colors } from '../../utils/constants'

export const ROOM_CSS = `
.svr, .svr * { box-sizing: border-box; }
.svr { background: ${Colors.background}; color: ${Colors.textPrimary}; min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 15px; }
.svr button { font: inherit; cursor: pointer; }
.svr-top { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid ${Colors.border}; background: ${Colors.surface}; position: sticky; top: 0; z-index: 5; flex-wrap: wrap; }
.svr-title { font-size: 17px; font-weight: 700; flex: 1 1 160px; min-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.svr-brand { color: ${Colors.primaryLight}; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; font-weight: 700; }
.svr-pres { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.svr-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px 3px 6px; border-radius: 999px; background: ${Colors.surfaceElevated}; border: 1px solid ${Colors.border}; font-size: 12px; color: ${Colors.textPrimary}; }
.svr-dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
.svr-btn { background: ${Colors.primary}; color: #fff; border: 0; border-radius: 10px; padding: 8px 14px; font-weight: 600; }
.svr-btn.sec { background: ${Colors.surfaceElevated}; border: 1px solid ${Colors.border}; color: ${Colors.textPrimary}; }
.svr-btn.danger { background: ${Colors.error}; }
.svr-btn:disabled { opacity: .5; cursor: default; }
.svr-btn.sm { padding: 5px 10px; font-size: 13px; border-radius: 8px; }
.svr-main { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 16px; padding: 16px; align-items: start; max-width: 1280px; margin: 0 auto; }
@media (max-width: 860px) { .svr-main { grid-template-columns: minmax(0, 1fr); padding: 12px; } }
.svr-card { background: ${Colors.surface}; border: 1px solid ${Colors.border}; border-radius: 14px; overflow: hidden; }
.svr-card + .svr-card { margin-top: 16px; }
.svr-card h3 { margin: 0; padding: 12px 14px; font-size: 13px; letter-spacing: .06em; text-transform: uppercase; color: ${Colors.textSecondary}; border-bottom: 1px solid ${Colors.border}; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.svr-body { padding: 12px 14px; }
.svr-tools { display: flex; gap: 4px; flex-wrap: wrap; padding: 8px 10px; border-bottom: 1px solid ${Colors.border}; background: ${Colors.surfaceElevated}; }
.svr-tool { background: transparent; border: 1px solid transparent; color: ${Colors.textPrimary}; border-radius: 8px; min-width: 34px; height: 32px; padding: 0 8px; }
.svr-tool.on { background: ${Colors.primaryGlow}; border-color: ${Colors.primary}; color: ${Colors.primaryLight}; }
.svr-tool:hover { background: ${Colors.border}; }
.svr-editor .ProseMirror { min-height: 52vh; padding: 16px; outline: none; line-height: 1.55; font-size: 16px; }
.svr-editor .ProseMirror h1 { font-size: 24px; margin: .7em 0 .3em; }
.svr-editor .ProseMirror h2 { font-size: 20px; margin: .7em 0 .3em; color: ${Colors.primaryLight}; }
.svr-editor .ProseMirror h3 { font-size: 17px; margin: .7em 0 .3em; color: ${Colors.primaryLight}; }
.svr-editor .ProseMirror p { margin: .35em 0; }
.svr-editor .ProseMirror ul, .svr-editor .ProseMirror ol { padding-left: 1.4em; }
.svr-editor .ProseMirror p.is-editor-empty:first-child::before { content: attr(data-placeholder); color: ${Colors.textMuted}; float: left; height: 0; pointer-events: none; }
.collaboration-carets__caret { position: relative; margin-left: -1px; margin-right: -1px; border-left: 1px solid; border-right: 1px solid; word-break: normal; pointer-events: none; }
.collaboration-carets__label { position: absolute; top: -1.45em; left: -1px; font-size: 11px; font-weight: 600; line-height: 1; white-space: nowrap; color: #fff; padding: 2px 6px; border-radius: 4px 4px 4px 0; user-select: none; }
.svr table { width: 100%; min-width: 330px; border-collapse: collapse; }
.svr th { text-align: left; font-size: 11px; color: ${Colors.textMuted}; text-transform: uppercase; letter-spacing: .05em; padding: 6px 4px; font-weight: 600; }
.svr td { padding: 3px 3px; }
.svr input, .svr select { width: 100%; background: ${Colors.background}; color: ${Colors.textPrimary}; border: 1px solid ${Colors.border}; border-radius: 8px; padding: 7px 8px; font: inherit; font-size: 14px; min-width: 0; }
.svr input:focus, .svr select:focus { outline: 1px solid ${Colors.primary}; border-color: ${Colors.primary}; }
.svr-total { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-top: 1px solid ${Colors.border}; font-size: 14px; }
.svr-ok { color: ${Colors.success}; font-weight: 700; } .svr-warn { color: ${Colors.warning}; font-weight: 700; }
.svr-tape { display: flex; flex-direction: column; gap: 6px; padding: 10px 0; border-bottom: 1px solid ${Colors.border}; }
.svr-tape:last-child { border-bottom: 0; }
.svr-tape audio { width: 100%; height: 36px; }
.svr-meta { font-size: 12px; color: ${Colors.textSecondary}; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.svr-badge { font-size: 10px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; padding: 2px 7px; border-radius: 999px; background: ${Colors.primaryGlow}; color: ${Colors.primaryLight}; }
.svr-badge.demo { background: #3B82F622; color: #93C5FD; }
.svr-muted { color: ${Colors.textSecondary}; font-size: 13px; }
.svr-center { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
.svr-panel { width: 100%; max-width: 420px; background: ${Colors.surface}; border: 1px solid ${Colors.border}; border-radius: 16px; padding: 24px; display: flex; flex-direction: column; gap: 14px; }
.svr-panel h1 { margin: 0; font-size: 22px; }
.svr-seg { display: inline-flex; border: 1px solid ${Colors.border}; border-radius: 10px; overflow: hidden; }
.svr-seg button { background: transparent; border: 0; color: ${Colors.textSecondary}; padding: 6px 12px; font-size: 13px; }
.svr-seg button.on { background: ${Colors.primary}; color: #fff; }
.svr-rec { display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: ${Colors.error}; animation: svrpulse 1s infinite; }
@keyframes svrpulse { 50% { opacity: .25; } }
.svr-modal-bg { position: fixed; inset: 0; background: #000a; z-index: 20; display: flex; align-items: center; justify-content: center; padding: 16px; }
.svr-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.svr-err { color: ${Colors.error}; font-size: 13px; }
`
