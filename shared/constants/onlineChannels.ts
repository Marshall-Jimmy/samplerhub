/**
 * Definitions for online sample channels that require explicit user consent.
 * Shared between the main process (enforcement) and renderer (agreement UI).
 */

export type OnlineChannelId = 'splice';

export interface AgreementText {
  zh: string;
  en: string;
}

export interface ChannelAgreement {
  channel: OnlineChannelId;
  /** Bump when the terms change materially — users must re-accept. */
  version: string;
  updatedAt: string;
  title: AgreementText;
  subtitle: AgreementText;
  sections: Array<{ heading: AgreementText; body: AgreementText }>;
  footer: AgreementText;
  acceptLabel: AgreementText;
  declineLabel: AgreementText;
  checkboxLabel: AgreementText;
}

export const SPLICE_AGREEMENT: ChannelAgreement = {
  channel: 'splice',
  version: '2026-12-30-v3',
  updatedAt: '2026-12-30',
  title: {
    zh: 'Splice 在线采样渠道使用协议（实验性）',
    en: 'Splice Online Channel Terms of Use (Experimental)',
  },
  subtitle: {
    zh: 'Splice 直连是默认关闭的实验性功能，仅限个人学习与试听评估。使用前请完整阅读并同意以下条款；不同意将无法搜索、试听或下载该渠道的任何内容。',
    en: 'Splice direct is an experimental, off-by-default feature for personal learning and auditioning only. Read and accept these terms before use; without consent, searching, previewing and downloading are disabled.',
  },
  sections: [
    {
      heading: { zh: '1. 实验性功能、渠道性质与风险', en: '1. Experimental status, nature of the channel and risks' },
      body: {
        zh: '本渠道采用 Splicerr 协议链路直连 Splice 的公开检索接口（surfaces-graphql.splice.com），用于帮助你在应用内发现素材。它不是 Splice 官方产品，与 Splice 及其关联公司没有任何合作、授权或背书关系。该功能默认关闭，仅可在“设置 → 通用 → 实验性功能”中手动开启；它可能违反 Splice 的服务条款，存在账号被限制或封停、接口随时变更或失效、以及版权争议等风险，全部由你自行评估与承担。请仅在法律允许的范围内将其用于个人试听、学习与选购评估，不要将其作为省钱下载或任何生产流程的依赖。',
        en: 'The Splice channel uses the Splicerr protocol to connect directly to Splice’s public search endpoint (surfaces-graphql.splice.com) so you can discover material inside the app. It is not an official Splice product and has no partnership, authorization or endorsement from Splice or its affiliates. The feature is off by default and can only be enabled manually in Settings → General → Experimental. It may violate Splice’s Terms of Service and carries risks of account restriction or suspension, API changes or shutdown at any time, and copyright disputes, all of which you evaluate and bear yourself. Use it only for personal auditioning, learning and purchase evaluation where lawful, and do not rely on it as a way to avoid paying or in any production workflow.',
      },
    },
    {
      heading: { zh: '2. 内容与音质', en: '2. Content and audio quality' },
      body: {
        zh: '本渠道的音源为 Splice 128 kbps 有损预览编码（preview_mp3）：试听为去扰后的 MP3，下载/导出会去扰、裁剪编码延迟（约 1105 采样）、按循环 BPM 对齐整拍并封装为 16-bit PCM WAV（容器为无损 PCM，但音质仍源自 128 kbps 预览编码）。本渠道不提供母带无损原文件、整包下载或订阅权益；预览链接有时效性（约 6 小时）。',
        en: 'Audio on this channel originates from Splice 128 kbps lossy preview encodings: playback uses descrambled MP3, while saving descrambles, trims encoder delay (~1105 samples), aligns loop BPM and wraps the result in a 16-bit PCM WAV (lossless PCM container of preview-grade audio). Master-quality WAVs, pack downloads and subscription entitlements are not included. Preview links expire (~6 hours).',
      },
    },
    {
      heading: { zh: '3. 你的责任', en: '3. Your responsibilities' },
      body: {
        zh: '样品的著作权归原始创作者与版权方所有。你同意：仅将本渠道用于个人试听、学习与选购评估；正式发行、商业使用或公开传播前，须自行通过 Splice 或版权方取得相应授权；不得批量抓取、镜像、转售、再分发试听库，不得用于训练AI模型或构建竞争性素材库。',
        en: 'Samples remain the property of their original creators and rights holders. You agree to use this channel only for personal auditioning, learning and purchase evaluation; to obtain proper licenses from Splice or the rights holders before any release, commercial use or public distribution; and not to bulk-scrape, mirror, resell or redistribute the preview library, nor use it for AI training or building competing libraries.',
      },
    },
    {
      heading: { zh: '4. 数据处理', en: '4. Data handling' },
      body: {
        zh: '搜索关键词与筛选参数会直接发送至 Splice 的检索接口（surfaces-graphql.splice.com），音频与波形文件从其公开 CDN/S3 拉取，不经过本地中转站；客户端不会发送你的 Splice 账号、Cookie、Token 或支付信息。你的“同意”记录仅保存在本机用户数据目录（含协议版本与时间）。',
        en: 'Search keywords and filters are sent directly to Splice’s search endpoint (surfaces-graphql.splice.com), and audio/waveforms are fetched from its public CDNs/S3 without a local relay. The client never sends your Splice account, cookies, tokens or payment details. Your acceptance record (agreement version and timestamp) is stored only in this device’s user data directory.',
      },
    },
    {
      heading: { zh: '5. 合规与免责', en: '5. Compliance and disclaimer' },
      body: {
        zh: '你应同时遵守 Splice 的服务条款、所在地区法律法规及版权规定。因超出个人试听/评估目的使用本渠道内容产生的任何版权纠纷或损失，由使用者自行承担；开发者与代理服务不承担连带责任。若你不同意上述任何一条，请选择“不同意”并停止使用该渠道。',
        en: 'You must also comply with Splice’s terms of service, local laws and copyright rules. Any copyright dispute or loss arising from use beyond personal audition/evaluation is solely your responsibility; the developers and proxy service accept no liability. If you disagree with any part above, choose “Decline” and do not use this channel.',
      },
    },
    {
      heading: { zh: '6. 协议更新', en: '6. Changes to these terms' },
      body: {
        zh: '协议可能随服务或法律要求更新；一旦版本变更，你需要重新阅读并同意后才能继续使用本渠道。同意记录与版本绑定，旧版本的同意不会自动延续。',
        en: 'These terms may be updated for service or legal reasons. When the version changes you must read and accept again before continuing. Consent is bound to a version and does not carry over automatically.',
      },
    },
  ],
  footer: {
    zh: '点击“同意并启用”即表示你已阅读、理解并同意以上全部条款；该同意仅对当前用户生效。',
    en: 'By choosing “Agree & Enable” you confirm that you have read, understood and accept all terms above. Consent applies to the current user only.',
  },
  acceptLabel: { zh: '我已了解风险，同意并启用', en: 'I understand the risks — Agree & Enable' },
  declineLabel: { zh: '不同意', en: 'Decline' },
  checkboxLabel: {
    zh: '我已阅读并理解上述风险，同意《Splice 在线采样渠道使用协议（实验性）》',
    en: 'I have read and understood the risks, and agree to the Splice Online Channel Terms of Use (Experimental)',
  },
};

export const CHANNEL_AGREEMENTS: Record<OnlineChannelId, ChannelAgreement> = {
  splice: SPLICE_AGREEMENT,
};

export const ONLINE_SOURCE_IDS = ['splice', 'pixabay', 'freesound', 'lotsofsounds', 'snddev'] as const;
export type OnlineSourceId = typeof ONLINE_SOURCE_IDS[number];
