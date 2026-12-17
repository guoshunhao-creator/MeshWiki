// 不依赖 React 的纯逻辑部分，供出站网关、服务器等使用
export { splitGenUi, stripInline, type Segment, type UiNode } from './parse';
export { evaluate, compile } from './expr';
export { contentToMarkdown } from './to-text';
