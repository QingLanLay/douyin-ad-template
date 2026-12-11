'use strict';
// 默认只使用仓库内文件；可显式传入其它已确认的H5模块目录。
const fs = require('node:fs');
const path = require('node:path');
const project = path.resolve(__dirname, '../..');
const destination = path.join(project, 'Assets/DouYinIconDemo/推荐流通用接入包/H5/FeedViewport');
const source = path.resolve(process.argv[2] || destination);
const files = ['feed-viewport.js', 'feed-viewport-controller.js', 'README.md', 'tests/feed-viewport.test.cjs', 'tests/feed-viewport-controller.test.cjs'];
const contents = new Map(files.map(relative => [relative, fs.readFileSync(path.join(source, relative))]));
const text = contents.get('feed-viewport.js').toString('utf8');
const begin = text.indexOf('function createFeedViewport(options)');
const end = text.indexOf('/* FEED_VIEWPORT_FACTORY_END */');
if (begin < 0 || end < begin) throw new Error('missing shared factory markers');
const template = fs.readFileSync(path.join(__dirname, 'FeedViewportBridge.template.txt'), 'utf8');
if (!template.includes('__FACTORY__')) throw new Error('missing bridge template marker');
const bridge = path.join(project, 'Assets/Plugins/WebGL/FeedViewportBridge.jslib');
fs.writeFileSync(bridge, template.replace('__FACTORY__', text.slice(begin, end).trim()));
if (fs.realpathSync(source) !== fs.realpathSync(destination)) {
  for (const [relative, content] of contents) {
    const target = path.join(destination, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}
console.log(JSON.stringify({ project, source, destination, bridge, repositoryLocalDefault: !process.argv[2] }));
