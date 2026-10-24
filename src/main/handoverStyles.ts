/** Self-contained report styles: system fonts, no assets or network dependencies. */
export const handoverStyles = `
:root{color-scheme:light;--ink:#1c303c;--muted:#52656e;--line:#d5dfe2;--accent:#17665e;--paper:#fff;--wash:#f3f6f6}
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:24px}
body{margin:0;background:#edf1f2;color:var(--ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.report{max-width:1120px;margin:40px auto;background:var(--paper);padding:40px 56px 24px;border:1px solid var(--line);box-shadow:0 8px 40px #1c303c0a}
h1,h2,h3,h4,h5,p,dl,figure{margin:0}
h1{font-size:42px;line-height:1.15;letter-spacing:-1.5px;margin:8px 0 10px;font-weight:650}
h2{font-size:24px;line-height:1.3;letter-spacing:-.5px;font-weight:650}
h3{font-size:20px;line-height:1.4;font-weight:650}
h4{font-size:14px;font-weight:700}
h5{font-size:14px;font-weight:650}
a{color:var(--accent);text-underline-offset:3px}
pre,code,.mono{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace}
pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4;font-size:12px;line-height:1.65}
td,th,dd,p,li,h3,h5,.mono,.host,.note-text{overflow-wrap:anywhere}
.meta{color:var(--muted);font-size:12px}
.eyebrow{font-size:10px;font-weight:750;letter-spacing:1.5px;text-transform:uppercase;color:var(--muted)}
.masthead{display:flex;justify-content:space-between;gap:16px;align-items:center;padding-bottom:24px;border-bottom:2px solid var(--ink)}
.brand{font-size:23px;font-weight:800;letter-spacing:1.5px}.brand span{font-size:10px;letter-spacing:1.6px;color:var(--muted);margin-left:9px}
.document-type{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:1px}
.hero{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,280px);gap:30px;align-items:end;padding:34px 0 22px}
.host{font-size:22px;color:var(--accent);font-weight:600}
.document-meta{font-size:12px}.document-meta>div{display:grid;grid-template-columns:65px minmax(0,1fr);gap:12px;margin-top:6px}.document-meta dt{color:var(--muted)}dd{margin:0}
.selection{max-width:750px;color:var(--muted);font-size:13px}
.metrics{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));border-block:1px solid var(--line);margin-top:26px;padding:18px 0}
.metric{display:flex;flex-direction:column;padding:0 20px;border-left:1px solid var(--line);font-size:11px;color:var(--muted)}.metric:first-child{padding-left:0;border:0}
.metric-value{font-size:30px;line-height:1.3;font-weight:650;color:var(--ink);font-variant-numeric:tabular-nums}
.metric.alert .metric-value{color:#ac3434}.metric.warning .metric-value{color:#926016}.metric.notice .metric-value{color:#285b81}
.coverage{background:#fff8eb;border:1px solid #e9d6ae;border-left:3px solid #ae7628;padding:16px 20px;margin:24px 0;font-size:13px}
.coverage h2,.coverage h4{font-size:14px;letter-spacing:0;margin-bottom:4px}.coverage ul{margin:6px 0 0;padding-left:20px}
.section-heading{margin-bottom:18px}.section-heading .eyebrow{display:block;margin-bottom:6px}
.finding-index{margin:32px 0 38px}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:12px}
thead{background:var(--wash)}th{text-align:left;font-weight:600}thead th{font-size:10px;text-transform:uppercase;letter-spacing:1px;padding:10px 12px;color:var(--muted)}
thead th:nth-child(1){width:5%}thead th:nth-child(2){width:45%}thead th:nth-child(3){width:16%}thead th:nth-child(4){width:34%}
tbody th,tbody td{padding:14px 12px;border-bottom:1px solid var(--line);vertical-align:top}tbody th{font-weight:500}tbody th a{font-size:14px;font-weight:650;text-decoration:none}
.index-number{color:var(--muted);font-variant-numeric:tabular-nums}.index-path{font-size:10px;color:var(--muted);margin:4px 0}.note-label{display:block;color:var(--accent);font-size:10px;font-weight:600;margin-top:5px}
.badge,.tag{display:inline-block;font-size:11px;line-height:1.5;border-radius:4px;padding:3px 8px;border:1px solid var(--line);font-weight:600}
.badge.alert{background:#fbeeee;color:#982e2e;border-color:#eac4c4}.badge.warning{background:#fff5e5;color:#81520e;border-color:#e7ce9e}.badge.notice{background:#eef4fb;color:#285778;border-color:#c7d9e8}
.tag{background:#fff;color:var(--muted);font-weight:500}.tags{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.finding{border:1px solid var(--line);border-top:3px solid var(--accent);margin-bottom:32px;scroll-margin-top:24px}
.finding-head{padding:22px 28px;background:#f7f9f9;border-bottom:1px solid var(--line)}
.finding-top{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px}
.finding-head h3{font-size:26px;letter-spacing:-.5px}.path{font-size:12px;margin:8px 0;color:var(--muted)}.finding-message{margin-top:10px}.finding-head>.meta{margin-top:8px}
.finding-body{padding:24px 28px}.finding-section+.finding-section{margin-top:24px;border-top:1px solid var(--line);padding-top:20px}.finding-section>h4{margin-bottom:12px}
.analyst-note{background:#eef6f3;border:1px solid #c5ded6;border-left:3px solid var(--accent);padding:16px 20px;margin-bottom:24px}
.note-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;margin-bottom:8px}.note-head h4{color:#155b52}.note-text{white-space:pre-wrap;font-size:14px}
.facts{font-size:12px}.facts>div{display:grid;grid-template-columns:145px minmax(0,1fr);gap:18px;padding:6px 0;border-bottom:1px solid #edf1f2}.facts>div:last-child{border:0}.facts dt{color:var(--muted)}.facts dd{min-width:0}.hashes dd{font-size:11px}
.reason{border:1px solid var(--line);border-radius:4px;padding:16px 20px;margin:12px 0}.reason-head{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px}.reason-score{margin-left:auto;font-size:11px;font-weight:600;color:var(--muted)}
.reason h5{margin-bottom:8px;color:#155b52}.reason p{margin:6px 0;font-size:13px}.reason .tags{margin:10px 0}.reason .tag{font-size:10px}.references{margin-top:12px;font-size:11px;color:var(--muted)}
.excerpt{margin-top:12px;border:1px solid var(--line);border-radius:3px}.excerpt figcaption{background:var(--wash);border-bottom:1px solid var(--line);padding:7px 12px;font-size:11px;font-weight:650}.excerpt figcaption span{display:block;color:var(--muted);font-size:10px;font-weight:400}.excerpt pre{padding:12px 14px;background:#fafbfb}
.related,.source-list{list-style:none;padding:0;margin:0}.related li,.source-list li{border-left:2px solid var(--line);padding-left:12px;margin:10px 0;font-size:12px}.related .meta{margin-top:4px}
.raw-record{margin-top:24px;border-top:1px dashed var(--line);padding-top:14px}.raw-record summary{cursor:pointer;font-size:12px;color:var(--muted)}.raw-record summary span{font-size:10px;margin-left:8px}.raw-record pre{padding:16px;background:var(--wash);margin-top:12px}
.scan-context{margin-top:48px;padding-top:28px;border-top:2px solid var(--ink)}.scan-context h3{font-size:14px;margin-bottom:12px}.context-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:32px}.context-grid .facts>div{grid-template-columns:105px minmax(0,1fr);gap:12px}.context-block{margin-top:24px}.mappings>div{grid-template-columns:1fr 1fr}.plain-list{padding-left:18px;margin:6px 0}
.issues{margin:0;padding-left:22px}.issues li{padding:12px 0;border-bottom:1px solid var(--line)}.issue-head{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:6px}.issues pre{background:var(--wash);padding:12px;margin-top:8px}.scope-note{font-size:12px;color:var(--muted);margin-top:24px}
footer{display:flex;justify-content:space-between;gap:16px;margin-top:32px;padding-top:18px;border-top:1px solid var(--line);font-size:10px;color:var(--muted)}
@media(max-width:760px){.report{margin:0;border:0;padding:24px 20px}.hero,.context-grid{grid-template-columns:1fr;gap:20px}.document-meta{max-width:400px}.brand span,.document-type{display:none}.metric{padding:0 10px}.metric-value{font-size:26px}.finding-head,.finding-body{padding:20px 16px}.finding-top{align-items:flex-start;flex-direction:column}.facts>div{grid-template-columns:110px minmax(0,1fr);gap:12px}h1{font-size:34px}thead th:nth-child(1),.index-number{display:none}thead th:nth-child(2){width:42%}thead th:nth-child(3){width:23%}thead th:nth-child(4){width:35%}tbody th,tbody td,thead th{padding:10px 6px}.reason{padding:14px 12px}footer{flex-wrap:wrap}}
@media print{
  @page{size:A4;margin:15mm 14mm}
  html{scroll-behavior:auto}body{background:#fff;font-size:10pt;color:#172b35}.report{max-width:none;margin:0;padding:0;border:0;box-shadow:none}
  h1{font-size:30pt}h2{font-size:18pt}.hero{padding:22px 0 16px}.masthead{padding-bottom:16px}.metrics{margin-top:18px;padding:12px 0}.metric-value{font-size:23pt}
  .finding-index{margin:24px 0}.finding{border:0;border-top:2px solid var(--accent);margin:24px 0;break-inside:auto}.finding-head{padding:14px 0;background:#fff;break-inside:avoid;break-after:avoid}.finding-head h3{font-size:19pt}.finding-body{padding:16px 0 0}
  .finding-section+.finding-section{margin-top:16px;padding-top:14px}.finding-section>h4{margin-bottom:8px}.reason{padding:12px 14px;break-inside:auto}.reason-head,h4,h5,figcaption{break-after:avoid}
  pre{font-size:8pt;white-space:pre-wrap;overflow-wrap:anywhere}.excerpt,.analyst-note,.facts{break-inside:avoid}.issues li{break-inside:auto}.note-head{break-after:avoid}.facts>div{break-inside:avoid;padding:4px 0}.finding-top{flex-direction:row;align-items:center}
  .excerpt{margin-top:8px}.excerpt figcaption{padding:4px 8px}.excerpt figcaption span{display:inline;margin-left:8px}.excerpt pre{padding:6px 10px;line-height:1.45}
  .coverage{break-inside:avoid;margin:18px 0;padding:12px 16px}.context-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}.scan-context{margin-top:24px}.section-heading{break-after:avoid}.context-block h3{break-after:avoid}
  thead{display:table-header-group}tr{break-inside:avoid}thead th:nth-child(1),.index-number{display:table-cell}thead th:nth-child(2){width:45%}thead th:nth-child(3){width:16%}thead th:nth-child(4){width:34%}
  .hero{grid-template-columns:minmax(0,1fr) minmax(0,250px)}.brand span,.document-type{display:inline}.raw-record,footer a{display:none!important}a{color:inherit;text-decoration:none}
  footer{font-size:8pt}.report-head,.badge,.tag,.analyst-note,.coverage,.excerpt figcaption{-webkit-print-color-adjust:exact;print-color-adjust:exact}
}
`
