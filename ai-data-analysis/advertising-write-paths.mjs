const docs='https://apidoc.lingxing.com/api-docs/newAd/';
const manage='/basicOpen/adReport/manage/';
const target='/basicOpen/adReport/spTarget/';

export const writeLevels={all:'全部',campaign:'广告活动',group:'广告组',keyword:'关键词与否定投放'};

export const writePaths=[
  {id:'campaign',level:'campaign',title:'活动预算与状态',
    effects:'影响整个广告活动的日预算或启停状态。',
    entry:'广告 → 活动管理 → SP 广告 → 广告活动 → 编辑',
    mcp:'put_campaigns_sp',api:manage+'putSpCampaign',doc:docs+'adReportManagePutSpCampaign/'},
  {id:'placement',level:'campaign',title:'广告位加价（Bid+）',
    effects:'活动级设置，影响该活动在指定广告位上的竞价调整。',
    entry:'广告 → 活动管理 → SP 广告 → 广告位 → 调整竞价',
    mcp:'put_campaigns_sp',api:manage+'putSpCampaign',doc:docs+'adReportManagePutSpCampaign/'},
  {id:'group',level:'group',title:'广告组默认出价与状态',
    effects:'影响广告组状态，以及继承广告组默认出价的投放。',
    entry:'广告 → 活动管理 → SP 广告 → 广告组',
    mcp:'put_adGroups_sp',api:manage+'putSpAdGroup',
    doc:'https://apidoc.lingxing.com/new/api-docs/newAd/adReportManagePutSpAdGroup/'},
  {id:'keyword',level:'keyword',title:'关键词独立出价（Bid）',
    effects:'调整所选关键词的独立出价或启停状态。',
    entry:'广告 → 活动管理 → SP 广告 → 关键词',
    mcp:'put_targets_sp',api:manage+'putSpKeyword',doc:docs+'adReportManagePutSpKeyword/'},
  {id:'create-campaign',level:'campaign',title:'创建 SP 广告活动',
    effects:'在所选广告账户创建活动。启用状态和预算会影响后续投放。',
    entry:'广告 → 活动管理 → SP 广告 → 创建广告活动',
    mcp:'advertising_create_sp_campaign',api:manage+'postSpCampaign',doc:docs+'manage/postSpCampaign/'},
  {id:'create-group',level:'group',title:'创建 SP 广告组',
    effects:'在指定父活动下创建广告组，并设置组级属性。',
    entry:'广告 → 活动管理 → SP 广告 → 广告活动详情 → 广告组',
    mcp:'advertising_create_sp_ad_group',api:manage+'postSpAdGroup',doc:docs+'manage/postSpAdGroup/'},
  {id:'add-keyword',level:'keyword',title:'新增 SP 关键词',
    effects:'为指定广告组增加关键词投放，匹配方式影响可触发的搜索。',
    entry:'广告 → 活动管理 → SP 广告 → 关键词 → 添加关键词',
    mcp:'post_keywords',api:target+'addKeywords',doc:docs+'report/SpAddKeywords/'},
  {id:'add-negative',level:'keyword',title:'添加否定关键词',
    effects:'在活动级或广告组级排除匹配流量，影响范围取决于选中的层级。',
    entry:'广告 → 活动管理 → SP 广告 → 活动或广告组 → 否定投放',
    mcp:'advertising_add_negative_keywords',api:target+'addNegativeKeywords',
    doc:'https://apidoc.lingxing.com/new/api-docs/newAd/report/SpAddNegativeKeywords/'},
  {id:'archive-negative',level:'keyword',title:'归档 SP 否定投放',
    effects:'归档指定的否定关键词或否定 ASIN，原排除条件可能随之解除。',
    entry:'广告 → 活动管理 → SP 广告 → 活动或广告组 → 否定投放',
    mcp:'advertising_sp_archive_negatives',api:target+'archiveNegatives',doc:docs+'report/SpArchiveNegatives/'}
];
