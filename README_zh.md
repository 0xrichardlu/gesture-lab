<p align="right"><a href="README.md">English</a> · <b>中文</b></p>

# Gesture Lab · 手中的光

**只用双手，玩水、萤火虫、会生长的花园、水中墨、化沙、手影和宇宙引力场。** 实时手部与人体追踪 + GPU 物理模拟，全部在浏览器里运行，摄像头画面不会上传到任何地方。

<p>
  <a href="https://0xrichardlu.github.io/gesture-lab/"><img alt="在线体验" src="https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-%E6%89%93%E5%BC%80%E6%B5%8F%E8%A7%88%E5%99%A8-e9d9a8?style=flat-square"></a>
  <img alt="MIT" src="https://img.shields.io/badge/license-MIT-b9d99a?style=flat-square">
  <a href="https://github.com/0xrichardlu/gesture-lab/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/0xrichardlu/gesture-lab?style=flat-square&color=ffb2a8"></a>
</p>

[![Gesture Lab](public/social.jpg)](https://0xrichardlu.github.io/gesture-lab/)

### ▶ [5 秒上手](https://0xrichardlu.github.io/gesture-lab/)
打开链接，点 **Start camera**，举起手就行。没有摄像头？点 **Use your mouse**，用鼠标（手机上用手指）代替手，对着一个画出来的“替身”玩。点 **Rec** 录一段最长 30 秒的短视频（再按一次提前结束）（MP4，可选全幅 / 方形 / 竖屏），在页面里直接下载或分享。

推荐桌面版 Chrome / Edge；较新的手机也能跑。

| 水 | 萤火虫 | 花园 |
|---|---|---|
| ![Water](docs/water.jpg) | ![Fireflies](docs/fireflies.jpg) | ![Garden](docs/garden.jpg) |

| 墨 | 沙 | 手影 |
|---|---|---|
| ![Ink](docs/ink.jpg) | ![Sand](docs/sand.jpg) | ![Shadows](docs/shadows.jpg) |

所有效果共同的原则：**特效要改变真实的画面，而不是贴在画面上。** 水会折射你的画面，萤火虫会照亮你的手和房间，植物吸收场景的颜色并把影子投在画面上。人像分割让每个效果都知道“你”在哪：可以绕到你身后、贴着你的轮廓、随你的动作而动。

## 七个作品

### 水
GPU 上解二维波动方程，用水面法线折射实时画面，带色散、菲涅尔反射、焦散和高光。
手指划过留下尾迹 · 捏合落下一滴水 · 张开手掌推出大浪 · 身体移动会搅动水面 · `1` `2` `3` 切换清水 / 糖浆 / 果冻 · `空格` 平静水面

### 萤火虫
350 只萤火虫按鸟群算法（boids）飞行，闪光通过 Kuramoto 耦合逐渐同步，和真实的萤火虫一样。它们的光真的会照亮经过的地方。
张开手掌保持不动，它们会一只只落到指尖 · 握拳惊散 · 双手捧起变成灯笼 · 挥手吹起一阵风 · 拍手让闪光同步扩散

### Orbit 宇宙引力场
一圈玻璃星球在你原本明亮的房间里绕着你公转。每颗球都是一枚小球透镜，里面是被倒置、放大的真实房间；环的前半圈从你身前经过并在你身上投下柔和阴影，后半圈从你身后经过。你的手在它们中间是实体：手指和手掌按手本身的速度拍开、推动玻璃球，每次碰到都会亮一下。张开手掌，一把球聚成一小堆停在掌前；合手或甩手就把它们扔出去，之后再飘回环上。拍手让一道折射波纹穿过整个房间。上面叠了一个 45 秒小游戏：张掌接住金色玻璃球（最高 x5 连击），把飞向你的黑曜石球拍开，三格护盾。

手划过星环把玻璃球拍开 · 张开手掌聚起一把、接住金球 · 合手或甩手把球扔出去 · 合掌让波纹穿过房间 · 鼠标模式：拖动＝手指拍球、右键拖动＝张掌聚球、按住 `F`＝合手扔出、点击触发爆发；回合结束后点击重开

### 花园
指尖画出藤蔓，沿路径生长出叶子、卷须和花朵；全部由弹簧骨架驱动，会随风摆、被手拨开再弹回。
指一下画藤蔓 · 另一只手张开花开、握拳花合 · 双手张开一秒，藤蔓沿你的轮廓爬满全身 · 比 V 字手势让花园凋谢

### 墨
实时流体模拟。指尖拖着墨在水里走，卷成涡旋，缓缓下沉成蘑菇状的墨团。墨是真实的颜料模型（靛蓝、胭脂、铬绿、藤黄），按吸光度相减混色：靛蓝加藤黄会变成深绿，薄处鲜艳、浓处发暗。
划手指拖墨 · 张开手掌搅动 · 捏合滴下一团墨 · `1` `2` `3` 水中墨 / 烟 / 光 · `空格` 清空

### 沙
手掌扫过身体，那一部分的你就化成沙被风吹走，露出身后的房间。沙子带着你真实的颜色，分尘、粒、片三种。握拳，沙子盘旋飞回，你重新拼合。
先侧身一秒让它记住背景 · 张开手掌扫过自己 · 握拳（或 `空格`）复原 · 等约 10 秒也会自己复原

### 手影
画面下方有一堆篝火，把你和你的手投影到身后的墙上，火光摇曳，影子也跟着颤动。摆出经典手影动物并保持一下，影子会睁开眼睛；一松手，它就从你手上跳下来，在墙上跑走（会躲到你身后，也会躲开你的手）。
比 V 字 = 兔子（两根手指是耳朵）· 手侧过来、四指并拢、拇指竖起 = 狗（放下小指张嘴）· 双手张开、手腕相靠 = 鸟 · `1` `2` `3` 直接召唤兔子 / 狗 / 鸟，`空格` 清空

### 全局按键与链接
`R` 录最长 30 秒短视频（先 3-2-1 倒计时，再按 `R` 提前结束）· `D` 显示手部关键点 · `Esc` 回首页。每个作品有独立链接，包括模式，例如 [`#/ink?mode=3`](https://0xrichardlu.github.io/gesture-lab/#/ink?mode=3)。链接加 `?synthetic=1` 不用摄像头即可运行。

| 鼠标 | 触屏 | 对应手势 |
|---|---|---|
| 拖动 | 单指 | 伸出食指 |
| 单击 | 轻点 | 捏合 |
| 右键拖动 | 双指 | 张开手掌 |
| 按住 `F` | 三指 | 握拳 |

## 做一个你自己的效果

每个效果就是一个 TypeScript 文件。从能跑的模板开始，不需要摄像头（鼠标就是手），完成后首页会出现一张署你名字的卡片。

```bash
npm install
npm run new-effect -- aurora "Aurora" 你的GitHub用户名
npm run dev    # 打开 http://localhost:5173/?synthetic=1#/aurora
```

接口和"怎样让效果有生命感"见 [docs/CREATING_EFFECTS.md](docs/CREATING_EFFECTS.md)（英文）；待认领的点子在 [`good first effect`](https://github.com/0xrichardlu/gesture-lab/labels/good%20first%20effect) 标签下；贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 本地运行

```bash
npm install        # 同时把 MediaPipe wasm 运行时复制到 public/wasm
npm run dev        # http://localhost:5173 （无摄像头：http://localhost:5173/?synthetic=1）
npm run build      # 静态构建到 dist/
```

## 技术要点

- **追踪不占主线程**：MediaPipe HandLandmarker 和人像分割跑在 Web Worker 里，主线程保持满帧渲染。
- **低延迟平滑**：One-Euro 滤波 + 最多 40 ms 的速度外推，特效始终贴着手。
- **Orbit 宇宙引力场**：每只手是一个碰撞体（20 根骨头是胶囊体、手掌是圆盘），带着每个关键点的速度，球按手的速度弹开；抓握用连续的张开度加迟滞，并给丢失追踪留 0.3 秒宽限，误识别一根手指不会把球堆掉；手里的球是带手掌速度前馈的弹簧（无延迟），彼此碰撞；松手时保留速度，环的回弹在 0.8 秒内逐渐恢复，所以扔出去是真的飞出去；正被手玩的球总是画在人物抠像前面；球用点精灵绘制，按远近排序并分在人物抠像前后两层，每颗都把摄像头画面当球透镜采样（倒像、放大、色散、菲涅尔、高光、焦散）；身前的球在人物上投下相乘阴影；拍手波纹通过 `Stage.setBgHooks` 对背景做 UV 扭曲。
- **墨**：GPU stable fluids（涡度约束、20 次 Jacobi 压力迭代、MacCormack 平流），染料存的是吸光度，按 Beer–Lambert 渲染，所以混色像颜料。
- **沙**：从画面中持续学习“没有人的房间”（clean plate），用三次 B 样条上采样的侵蚀网格 + 多层噪声做碎裂边缘，实例化渲染三种沙粒，旋度噪声风场。
- **短视频**：合成 WebGL 与 HUD 画布，按人物位置裁切成所选比例，烧录带链接的小水印，浏览器支持时录 H.264 MP4。

更多细节见 [英文 README](README.md#how-it-works)。

## 隐私

一切都在本地运行，摄像头画面只在你的浏览器里处理，不会上传。

## 许可

[MIT](LICENSE)
