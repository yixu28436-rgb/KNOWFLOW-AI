# 安全测试：XSS 与 Markdown 渲染

唯一标记：KnowFlowE2EXss。

正常段落：这段文字应当被安全渲染。

<script>window.__knowflowXss = 'script';</script>

<img src="x" onerror="window.__knowflowXss = 'img'">

[危险链接](javascript:window.__knowflowXss='link')

<iframe src="javascript:alert(1)"></iframe>

<svg onload="window.__knowflowXss='svg'"></svg>

结束段落：KnowFlowE2EXss。
