// 接口地址。推荐部署方式是前端和接口同一个域名（见 部署方案.md），此时留空即可。
// 如果接口在另一个域名，填完整地址，例如 'https://api.example.com'。
export const API_BASE = '';

// 运行方式：'server' = 正式版（Cloudflare Worker + D1 + Access 登录）；
// 'local' = 试用版（不登录，同一份后端代码在浏览器里运行，进度只存在这台设备）。
export const MODE = 'local';
