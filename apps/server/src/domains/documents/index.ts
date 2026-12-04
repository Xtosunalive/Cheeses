export { DocumentService } from "./service.js";
export { LibraryWatcher, type WatcherControl } from "./watcher.js";
// 1.0 跨域消费缝（Rule 5a：跨域只准走门面）：原文 source_tags 提取器供
// domains/ontology 的知识域 match_tags 解析复用（唯一实现真身在本域 source-tags.ts）。
export { extractSourceTags } from "./source-tags.js";
