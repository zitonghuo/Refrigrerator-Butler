// Fill cloudEnv after creating a WeChat Cloud Development environment.
module.exports = {
  appName: '小满冰箱',
  appId: 'wx8afbc664265f1bc0',
  cloudEnv: 'cloud1-d1guygnthc98774ff',
  functionName: 'fridgeApi',
  mediaCloudEnabled: false,
  // 照片统一走 fridgeApi；公网计数地址和令牌只配置在云函数环境变量中。
  visionUrl: '',
  devtoolsVisionUrl: '',
  singleVisionLocal: false,
  visionToken: '',
  policyVersion: '2026-10-27-reminders',
  operator: '冷鲜栈',
  contactEmail: 'lzy19718010985@outlook.com'
};
