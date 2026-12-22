// Which meaning of a Chinese word leads its card. CC-CEDICT lists meanings by history, so many everyday words open with one
// a learner never meets first: 本 "root; stem" in 三本书, 刚 "hard; firm" in 刚到家, 别 "to leave" in 别走, 质量 "mass".
// Nothing is dropped here and no reading changes; only the order of an entry's meanings, or of two entries with one reading.
import type { DictEntry } from '../types';

export interface Around {
  /** The token before and after the word, as the page has them ('' at the edge of a paragraph). */
  prev?: string;
  next?: string;
  /** The word is a character of a longer word (the card's character list): 本 in 本来 counts no books. */
  part?: boolean;
}

/** 三, 两百多, 好几, 第二, 25: the token before a measure word. (万一 and 千万 are words of their own.) */
export const NUMBER = /^(?!万一$|萬一$|千万$|千萬$|一一$)[第好这那每這]?(?:[零〇一二三四五六七八九十百千万萬亿億几幾两兩俩半数數多]+|[0-9０-９][0-9０-９.,]*|多少|若干)$/;
/** 这本书, 那条河, 每家店: what else stands before a measure word. */
const POINTER = /^(这|這|那|哪|每|各|某|另|整|头|頭|同|任何)$/;
const CLASSIFIER = /\bclassifier\b|^measure word\b/i;

/**
 * Words that count. The value is the meaning that leads after a number when the first "classifier for …" line is not the best one
 * (三天 "day", 五百克 "gram"); true: that line. Nouns that only sometimes count (手 眼 面 刀 水) are left out: 两手 is two hands.
 */
export const COUNTED: Readonly<Record<string, true | RegExp>> = {
  本: true, 张: true, 条: true, 位: true, 名: true, 家: true, 匹: true, 座: true, 套: true, 部: true, 把: true, 支: true, 枝: true,
  份: true, 辆: true, 件: true, 只: true, 项: true, 封: true, 幅: true, 副: true, 棵: true, 颗: true, 朵: true, 粒: true, 滴: true,
  次: true, 遍: true, 趟: true, 顿: true, 番: true, 场: true, 阵: true, 群: /^(group|flock)/, 双: /^pair/, 对: /^a pair/, 首: true,
  篇: true, 根: true, 间: true, 所: true, 批: true, 届: true, 组: /^(group|classifier)/, 架: true, 台: true, 盏: true, 桩: true, 株: true,
  排: true, 束: true, 串: true, 种: true, 样: true, 起: true, 轮: true, 期: true, 集: true, 顶: true, 扇: true, 股: /smoke, smells/,
  尊: true, 具: true, 道: true, 节: true, 杆: true, 册: true, 幢: true, 栋: true, 堆: /^(pile|heap)/, 层: /^layer/, 回: /occurrences/,
  派: true, 堂: true, 桌: true, 款: true, 段: /^(section|segment|classifier)/, 遭: true, 贴: true, 叠: true, 格: true, 轴: true,
  天: /^day/, 点: /o'clock/, 度: /^degree \(/, 克: /^gram/, 米: /^meter/, 号: /^number/, 周: /^week/, 分: /^(minute \(unit of time|a point)/,
  成: /^one tenth/, 世: /^(generation|lifetime)/, 代: /^generation/, 块: /^(lump|classifier)/,
};
/** After 这 那 每 … only words that do little but count: 那门 is that door, 这点 is this bit, 上次 a word of its own. */
export const POINTED = new Set([...'本张条位名家匹座套部把支份辆件只项封幅副棵颗朵次遍趟顿场阵群双篇间所批届架台盏桩株种轮期集股节册幢栋层段派款组']);

const TITLE = /^(某|先生|太太|小姐|女士|老师|老師|医生|醫生|大夫|教授|师傅|師傅|经理|經理|老板|老闆|警官|队长|隊長|校长|校長|主任|科长|科長|局长|局長|处长|處長|市长|市長|省长|省長|书记|書記|总统|總統|总理|總理|主席|同学|同學|阿姨|叔叔|大妈|大媽|大爷|大爺|大哥|大姐|大嫂|将军|將軍|律师|律師|护士|護士|导演|導演|博士)$/;
const SURNAMES = new Set([...'王李张刘陈杨赵黄周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧肖程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文鲁庄严牛温季俞章葛路关包吉柳安洪柯施水花明白']);

interface Rule {
  /** The meanings that go first (in the entry's own order). */
  lead: RegExp;
  /** The traditional spelling of the word meant, where the simplified one stands for two. */
  trad?: string;
  prev?: RegExp;
  next?: RegExp;
}

const HAN = /^\p{Script=Han}/u;
/** As `prev`: on a page, whatever stands there (a rule with neighbors is passed over for a word standing alone). */
const ON_PAGE = /^/;
/** The heroes the novels name by surname alone: 关、张二人. */
const NAMED_ALONE = new Set([...'关张刘赵曹袁孙吕周']);

/**
 * Checked by hand, word by word, against the HSK lists and the bundled novels. The first rule that fits the neighbors wins; a rule
 * that asks nothing of them also serves a word standing alone (a search result, the character list). Where a novel means the
 * older sense, a rule above says when: 上表 is a memorial to the throne, 看了看表 a watch.
 */
export const RULES: Readonly<Record<string, readonly Rule[]>> = {
  '质量 zhi4 liang4': [{ lead: /^quality \(/ }],
  '环节 huan2 jie2': [{ lead: /integrated whole/ }],
  '台风 tai2 feng1': [{ lead: /^typhoon/, trad: '颱風' }],
  '香烟 xiang1 yan1': [{ lead: /^cigarette/, trad: '香菸' }],
  '可乐 ke3 le4': [{ lead: /^amusing/, prev: /^(岂不|豈不|不亦|真|甚|最|很|十分|更|好不)$/ }, { lead: /cola/ }],
  '裁判 cai2 pan4': [{ lead: /umpire/ }],
  '局 ju2': [{ lead: /^office/, trad: '局' }],
  '谷 gu3': [{ lead: /^valley/, trad: '谷' }],
  '丰 feng1': [{ lead: /^abundant/, trad: '豐' }],
  '致 zhi4': [{ lead: /to cause; to lead to/, trad: '致' }],
  '派 pai4': [{ lead: /^clique/, prev: /^(本|各|此|贵|貴|敝|该|該|左|右|学|學|门|門|别|別)$/ }, { lead: /^to send/ }],
  '卡 ka3': [{ lead: /^to (stop|block)/, prev: /^(被|给|給)$/ }, { lead: /^to (stop|block)/, next: /^(在|住|着|著|死)/ }, { lead: /card$/ }],
  '刚 gang1': [{ lead: /^\(literary\) hard/, prev: /^(以|太|至|性|外)$/ }, { lead: /^just;/ }],
  '牢 lao2': [
    { lead: /^firm/, prev: /([抓握站记記绑綁捆拴锁鎖钉釘粘扎系繫]|^(不|很|更|得))$/ }, { lead: /^firm/, next: /^(牢|钉|釘|记|記|固|牢牢)/ }, { lead: /^prison/ },
  ],
  '挺 ting3': [{ lead: /^to stick out/, next: /^(着|著|起|出|直|胸|身)/ }, { lead: /^(straight|to \(physically)/, next: /^(了|一|丈|枪|槍|鎗|矛|戟|刀|剑|劍|杖|戈)/ }, { lead: /^(\(coll\.\) quite|very)/ }],
  '克 ke4': [{ lead: /^gram/, prev: /^(每|多少)$/ }, { lead: /^to (subdue|overcome)/, prev: ON_PAGE }, { lead: /^gram/ }],
  '周 zhou1': [
    { lead: /^week/, prev: /^(上|下|这|這|那|每|本|整|当|當|前|后|後|头|頭|隔|近|双|雙|单|單)$/, next: /^$|^[\p{P}\p{S}]|^(我|你|他|她|咱|大家|的|有|是|就|都|要|没|沒|不|很|内|內|末|里|裡|开始|開始|又|也|还|還|会|會|去|来|來|因为|因為|工作|考试|考試|放假|回|见|見|[一二三四五六日天])/u },
    { lead: /^week/, next: /^(末|日|一|二|三|四|五|六|报|報|刊|内|內|期)$/ }, { lead: /^Zhou/, prev: ON_PAGE }, { lead: /^week/ },
  ],
  '度 du4': [{ lead: /^(to pass|to spend)/, next: HAN }, { lead: /^(measure|limit|extent)/, prev: HAN }, { lead: /^degree \(/ }],
  '封 feng1': [
    { lead: /^to seal/, next: /^(住|上|好|死|闭|閉|口|门|門|路|城|山|锁|鎖|条|條|库|庫|了口|了门)/ },
    { lead: /^to (confer|grant|bestow)/, next: HAN }, { lead: /^to seal/, prev: HAN }, { lead: /^classifier/ },
  ],
  '差 cha4': [{ lead: /^wrong/, next: /^矣/ }, { lead: /^(wrong|not up to standard)/, prev: /^不$/ }, { lead: /^not up to standard/, prev: /^(很|太|更|最|较|較|真|特别|特別|非常)$/ }, { lead: /^to fall short/ }],
  '别 bie2': [
    { lead: /^to leave/, prev: /^(而|相|拜|作|辞|辭|告|离|離|送|惜|握|久|阔|闊|话|話|谢|謝|一|就此|生离|死)$/ }, { lead: /^to leave/, next: /^了$/ },
    { lead: /^\(bound form\) other/, next: /^(有|无|無|个|個|处|處|院|号|號|种|種|物|事)$/ },
    { lead: /^don't/ },
  ],
  '点 dian3': [
    { lead: /^to light/, next: /^(火|灯|燈|烟|煙|香|着|著|燃|蜡|蠟|炮|了灯|了火)/ },
    { lead: /to select/, next: /^(菜|餐|歌|单|單|酒|起|兵|军|軍|齐|齊|与|與|将|將|了兵|名|选|選|人马|人馬)/ },
    { lead: /^to nod/, next: /^(头|頭)/ },
    { lead: /^point;/, prev: /^(个|個|的|亮|斑|雨|墨|污|圆|圓)$|[黑红紅白]$/ },
    { lead: /^a small amount/, prev: /^(有|早|晚|快|慢|多|少|大|小|好|轻|輕|高|低|远|遠|近|吃|喝|买|買|给|給|说|說|懂|会|會|一|半|这|這|那|丁|早些)$/ },
    { lead: /^to (touch|mark)/, next: HAN }, { lead: /^point;/, prev: ON_PAGE }, { lead: /o'clock/ },
  ],
  '次 ci4': [
    { lead: /^inferior/, prev: /^(很|太|更|最|真)$/ }, { lead: /^(order|sequence)/, prev: /^(房|名|座|席|依|以)$/ },
    { lead: /^(next in|second)/, next: /^(日|年|子|要|第|货|貨|品|等|序|晨|夜|早|女|男|席|长|長|月|回|后|後|行|渐|漸|又|则|則)/ }, { lead: /^classifier/ },
  ],
  '项 xiang4': [
    { lead: /^back of neck/, next: /^(上|下|后|後|间|間|前|中|带|帶|颈|頸|背|圈)/ }, { lead: /^back of neck/, prev: /^(颈|頸|脖|马|馬|鹅|鵝|刀|临|臨|长|長|短|的|他|她|我)$/ }, { lead: /^(item|thing)/ },
  ],
  '松 song1': [
    { lead: /^(loose|to loosen|to relax)/, trad: '鬆', prev: /^(很|太|不|放|带|帶|有点|有點|稍|略|没|沒|手|一)$/ },
    { lead: /^(loose|to loosen|to relax)/, trad: '鬆', next: /^(了|开|開|口|手|绑|綁|动|動|一口|软|軟)/ },
  ],
  '帅 shuai4': [
    { lead: /^(handsome|\(coll\.\) cool)/, prev: /^(很|真|太|好|最|更|挺|又|不|多|超|帅|高|的|得|那么|这么|那麼|這麼|特别|特別|非常|有点|有點|长得|長得|还|還|够|夠)$/ },
    { lead: /^(handsome|\(coll\.\) cool)/, next: /^(哥|气|氣|呆|得|啊|的|了|极|極|呀|吧|吗|嗎)/ }, { lead: /commander/, prev: ON_PAGE }, { lead: /^(handsome|\(coll\.\) cool)/ },
  ],
  '烂 lan4': [{ lead: /soft/, prev: /^(煮|炖|燉|蒸|煨|焖|燜|熬|得)$/ }, { lead: /^(rotten|worn out)/ }],
  '挣 zheng4': [{ lead: /^to struggle/, next: /^(脱|脫|开|開|扎|断|斷|起|不|出|着|著|命|挫|侧|側|了一)/ }, { lead: /^to struggle/, prev: /^(扎|紮|强|強)$/ }, { lead: /^to make/ }],
  '理 li3': [
    { lead: /^to pay attention/, prev: /(不|没|沒|别|別|莫|休|甭|懒得|懶得|爱|愛|再|谁|誰|来|來)$/ },
    { lead: /^to pay attention/, next: /^(我|你|您|他|她|它|咱|谁|誰|人|会|會|睬|那|这|這)/ },
    { lead: /^to manage/, next: /^(国|國|军|軍|朝|事|民|政|财|財|家)/ },
    { lead: /^to (put in order|tidy up)/, next: /^(了|发|髮|头发|頭髮)$/ }, { lead: /^(reason|logic|truth)/ },
  ],
  '股 gu3': [{ lead: /^strand/, prev: /^(双|雙)$/ }, { lead: /^thigh/, prev: /^(刺|割|屁|两|兩)$/ }, { lead: /stock; share/ }],
  '关 guan1': [
    { lead: /^to concern/, prev: /^(不|干|何|无|無)$/, next: /^(我|你|您|他|她|咱|谁|誰|人|事)/ },
    { lead: /^mountain pass/, prev: /^(过|過|出|入|守|闯|闖|叩|破|夺|奪|抵|临|臨|攻|献|獻|下|到|离|離|此|边|邊|险|險|雄|那|这|這|取|近|至|上|一|二|三|五|第.)$/ },
    { lead: /^mountain pass/, next: /^(外|内|內|前|下|隘|中|西|东|東|南|北)/ }, { lead: /^to close/ },
  ],
  '困 kun4': [
    { lead: /^(to trap|hard-pressed)/, trad: '困', prev: /^(被|围|圍|所|受|久|贫|貧|穷|窮|坐|力|为|為|之|其|解)$/ },
    { lead: /^(sleepy|tired)/, trad: '睏', next: /^(了|得|的|极|極|死了|倦|乏|意|觉|覺|不|吗|嗎|吧|啊|呢|就|也|又)/ },
    { lead: /^to trap/, trad: '困', next: HAN }, { lead: /^(sleepy|tired)/, trad: '睏' },
  ],
  '订 ding4': [{ lead: /^to order/ }],
  '修 xiu1': [
    { lead: /^to cultivate/, next: /^(身|道|行|真|炼|煉|仙|心|德|成|佛|持|善|性|得|来|來|福|禅|禪)/ },
    { lead: /^to (study|take)/, next: /^(课|課|学分|學分|专业|專業|了两门|完课)/ },
    { lead: /^to write/, next: /^(书|書|史|表|书信|書信)/ },
    { lead: /^to build/, next: /^(路|桥|橋|房|房子|庙|廟|铁路|鐵路|水库|水庫|寺|坟|墳|墙|牆|坝|壩|塔|楼|樓|殿|城|公路|渠|盖|蓋|建)/ }, { lead: /^to (repair|build)/ },
  ],
  '店 dian4': [
    { lead: /^inn/, prev: /^(投|住|客|旅|宿|歇|赁|賃|野|村|荒|安歇|寻|尋|觅|覓|黑|下)$/ }, { lead: /^inn/, next: /^(小二|房钱|房錢|主人|家)/ }, { lead: /shop; store/ },
  ],
  '较 jiao4': [
    { lead: /to compare/, prev: /^(考|计|計|比|相)$/ }, { lead: /^compared to/, prev: /^(与|與|和|同|跟)$/ },
    { lead: /^compared to/, next: /^(之|前|去年|上年|往年|昨|往日|从前|從前|第)/ }, { lead: /relatively/ },
  ],
  '本 ben3': [
    { lead: /^originally/, next: /^(想|来|來|是|要|不|该|該|欲|已|就|有|无|無|非|可|能|打算|以为|以為|当|當|待|为|為|姓|应|應|应该|應該|属|屬|意|待要)$|^[不无無没沒]/ },
    { lead: /one's own|the current/, next: HAN }, { lead: /^capital;/, prev: /^(赚|賺|赔|賠|折|够|夠|亏|虧|还|還|蚀|蝕|老|血|成)$/ }, { lead: /root; stem/, prev: HAN }, { lead: /^classifier/ },
  ],
  '方 fang1': [{ lead: /^side/, prev: /^(双|雙|对|對|我|敌|敵|校|警|官|女|男|一|两|兩|三|四|各|多|资|資|劳|勞|买|買|卖|賣|东|東|西|南|北|甲|乙|军|軍|院|厂|廠)$/ }],
  '张 zhang1': [{ lead: /^to (open|spread)/, prev: ON_PAGE }, { lead: /^classifier for flat/ }],
  '条 tiao2': [{ lead: /^(strip|item)/, prev: ON_PAGE }, { lead: /^classifier/ }],
  '层 ceng2': [{ lead: /^floor/, prev: /^第/ }, { lead: /^(layer|floor)/ }],
  '套 tao4': [{ lead: /^to (cover|encase)/, prev: ON_PAGE }, { lead: /^classifier/ }],
  '组 zu3': [{ lead: /^(group|team)/ }],
  '支 zhi1': [{ lead: /^to support/, prev: ON_PAGE }, { lead: /^classifier/ }],
  '匹 pi3': [{ lead: /^classifier/ }],
  '批 pi1': [{ lead: /^to (act on|criticize|pass on)/, prev: ON_PAGE }, { lead: /^classifier/ }],
  '届 jie4': [{ lead: /^to (arrive|become due)/, next: /^(时|時|期|满|滿)/ }, { lead: /^(classifier|period)/ }],
  '遍 bian4': [{ lead: /^(everywhere|all over)/, prev: ON_PAGE }, { lead: /^classifier/ }],
  '种 zhong3': [{ lead: /^seed/, prev: /^(留|播|撒|下|配|传|傳|绝|絕|育|选|選|良)$/ }, { lead: /^(kind|type)/ }],
  '号 hao4': [
    { lead: /^name/, prev: /^(道|法|别|別|绰|綽|名|字|僧|其|自|外|贵|貴|雅|帝)$/ }, { lead: /^name/, next: /^(曰|为|為|叫|称|稱|作)/ }, { lead: /^name/, prev: /^[，,、]$/, next: HAN },
    { lead: /^signal/, prev: HAN }, { lead: /^number/ },
  ],
  '行 xing2': [
    { lead: /^all right/, prev: /^$|^[\p{P}\p{S}]/u, next: /^$|^[\p{P}\p{S}]|^(吗|嗎|吧|啊|么|麼|呀|啦|嘛)$/u },
    { lead: /^all right/, prev: /^(不|也|还|還|就|都|才|真|这样|這樣|那样|那樣|怎么|怎麼|样|樣|总|總|只要|那就|这就|這就|倒|还不|還不)$/, next: /^$|^[\p{P}\p{S}]|^(吗|嗎|吧|啊|了|么|麼|呀|啦|的|嘛)$/u },
    // (行了！ "enough" and 行了三日 "went on for three days" look alike from here: both lead.)
    { lead: /to walk|^all right/, next: /^了$/ },
    { lead: /^\(bound form\) to walk/, prev: ON_PAGE }, { lead: /^all right/ },
  ],
  '倒 dao4': [
    { lead: /^to pour out/, next: /^(水|茶|酒|掉|出|进|進|入|杯|满|滿|垃圾|开水|開水|咖啡|了杯|碗)/ },
    { lead: /^to (invert|go backward)/, prev: /^(把|给|給|又|往|向|朝)$/ },
    { lead: /^contrary/, next: HAN }, { lead: /^to (pour|tip) out/ },
  ],
  '朝 chao2': [
    { lead: /^imperial/, prev: /^(入|上|早|临|臨|退|满|滿|在|本|来|來|归|歸|还|還|罢|罷|汉|漢|唐|宋|明|清|元|一|两|兩|历|歷|前|先|当|當|此|圣|聖|天|南|北|立|坐|设|設|视|視|于|於|同|累|两|三|到|回|出|这|這|那|我|今|隋|晋|晉|魏|周|秦)$/ },
    { lead: /^(facing|towards)/, next: /^(我|你|您|他|她|它|前|后|後|东|東|西|南|北|外|左|右|着|著|门|門|窗|天|地|这|這|那|大家|屋|楼|樓|山|河|村|家|自己|对方|對方|四|车|車|街|路|院|大|下面|上面|里面|裡面|外面|前面|后面|後面|人)/ },
    { lead: /^imperial/, prev: ON_PAGE }, { lead: /^(facing|towards)/ },
  ],
  '将 jiang1': [{ lead: /^will/, next: /^(会|會|在|要|是|有|成为|成為|近|与|與|继续|繼續|开始|開始|离开|離開|举行|舉行|进行|進行|对|對|不|被|继|繼|从|從|面临|面臨|至|进入|進入|达|達|到|死|尽|盡|晚|夜|欲|及|亡|终|終|永远|永遠|很|更|再|由)$/ }, { lead: /^\(older/, prev: ON_PAGE }, { lead: /^will/ }],
  '团 tuan2': [{ lead: /^(group|regiment|society)/, prev: /^(个|個|本|全|该|該|旅行|旅游|旅遊|代表|剧|劇|文工|我们|我們|师|師)$/ }, { lead: /^(round|lump|ball)/, prev: HAN }, { lead: /^(group|society)/ }],
  '糟 zao1': [
    { lead: /^dregs/, prev: /^(酒|酿|釀|食)$/ }, { lead: /^pickled/, next: /^(醃|腌|鱼|魚|肉|鸭|鴨|鹅|鵝|蛋)/ }, { lead: /^(ruined|messy)/, next: /^(塌|蹋|踏)/ }, { lead: /^(rotten|messy|ruined)/ },
  ],
  '呆 dai1': [{ lead: /^to stay/, next: /^(在|到|会儿|會兒|一会|一會|下去|过|過|几|幾|久)/ }],
  '待 dai1': [{ lead: /^to stay/ }],
  '胆 dan3': [{ lead: /^(courage|guts)/ }],
  '戏 xi4': [{ lead: /^(drama|play|show)/ }],
  '版 ban3': [{ lead: /^(edition|version)/ }],
  '当 dang1': [{ lead: /^(when|during)/, prev: /^$|^[\p{P}\p{S}]/u, next: /^(我|你|您|他|她|它|我们|我們|你们|你們|他们|他們|她们|她們|人们|人們|大家)/ }],
  '面 mian4': [{ lead: /^noodles/, trad: '麵', prev: /^(碗|盘|盤|吃|煮)$/ }, { lead: /^flour/, trad: '麵', prev: /^(袋|斤|揉|和|擀|磨)$/ }],
  '篇 pian1': [{ lead: /^piece of writing/ }],
  '表 biao3': [
    { lead: /^memorial/, prev: /^(上|奉|具|拜|呈|修|进|進|草|作|读|讀|览|覽|降|此|谢|謝|贺|賀|献|獻|其)$/ }, { lead: /^memorial/, next: /^(奏|章|文|到|至|曰|云|请|請|称|稱|荐|薦|辞|辭|申|略)/ },
    { lead: /^watch/, prev: /^(看|瞧|戴|块|塊|只|隻|手|买|買|修|怀|懷|对|對|的|金|摘|掏出|了看)$/ }, { lead: /^watch/, next: /^(针|針|带|帶|盘|盤|走|停|坏|壞|慢|快|店)/ },
    { lead: /^table/, prev: /^(填|张|張|列|份|画|畫|制|製|统计|統計|价格|價格|时间|時間|课程|課程|登记|登記|申请|申請|下|如下|见|見|附|报|報)$/ }, { lead: /^table/, next: /^(格|中|里|裡|裏|上)/ },
    { lead: /^exterior/, prev: /^一$/ }, { lead: /^to show/, next: HAN }, { lead: /^watch/ },
  ],
};

/** In these the meaning that leads for the word alone says nothing about the character inside a longer word (别人, 表示, 将军). */
const KEEP_IN_WORDS = new Set([...'别点号周克度朝将行方挺表当倒次层']);

/** The entry with the meanings `lead` matches in front (each group in its own order); null when it has none. */
const first = (e: DictEntry, lead: RegExp): DictEntry | null => {
  const defs = [...e.defs.filter((d) => lead.test(d)), ...e.defs.filter((d) => !lead.test(d))];
  if (!lead.test(defs[0] ?? '')) return null;
  return defs.every((d, i) => d === e.defs[i]) ? e : { ...e, defs };
};
const put = (entries: DictEntry[], at: number, e: DictEntry): DictEntry[] => (at === 0 && e === entries[0] ? entries : [e, ...entries.slice(0, at), ...entries.slice(at + 1)]);
const same = (a: DictEntry, b: DictEntry) => a.pinyin.toLowerCase() === b.pinyin.toLowerCase() && a.simp === b.simp;

/** The meaning of a word that counts what follows it (三本书, 这条河), or null where it does not count. */
function countingSense(w: string, p: string, n: string): RegExp | null {
  const number = NUMBER.test(p);
  // (那张三, 那李四 are people.)
  if (!number && !(POINTED.has(w) && POINTER.test(p) && HAN.test(n) && !NUMBER.test(n))) return null;
  if (w === '块' && /^$|^[\p{P}\p{S}]|^[钱錢多一二三四五六七八九]/u.test(n)) return /money and currency/;
  // 三点了 "o'clock", 两点红晕 "spots"; a chapter heading's 第一回, and 去过两回 "twice"; 一股香味, 一股泉水, 一股土匪.
  if (w === '点' && HAN.test(n) && !/^(钟|鐘|半|多|了|到|就|左右|以后|以後|前|才|整|开|開|出|上|下|睡|起|吃|的|来|來|见|見|[零〇一二三四五六七八九十])/.test(n)) return /^point;/;
  // 阮小二道：「…」 and 阮小二家 end in a name, not a number; 坐了第五位 is a seat; 两盏茶 are cups; 一派清泉; 两阵对圆 are armies.
  if (w === '道' && !HAN.test(n)) return null;
  if (w === '家' && p === '二') return null;
  if (w === '位' && /^第/.test(p) && !HAN.test(n)) return null;
  if (w === '盏' && !/(灯|燈|烛|燭)$/.test(n)) return null;
  if (w === '派' && p === '一') return /preceded by 一/;
  if (w === '阵' && p !== '一' && !/^(风|風|雨|雪|笑|哭|香|狂|大|轻|輕|清|寒|冷|热|熱|急|阴|陰|旋|怪|喧|剧|劇|疼|痛|脚|腳|凉|涼|沉|掌)/.test(n)) return null;
  // 九十分 a mark or the minute, 五分钱 cents, 七八分醉 tenths.
  if (w === '分' && /^(钱|錢)/.test(n)) return /^0\.01 yuan/;
  if (w === '分' && HAN.test(n) && !/[十0-9]/.test(p)) return /^(fraction|one tenth)/;
  if (w === '回' && /^第/.test(p) && !HAN.test(n)) return /literary divisions/;
  if (w === '股' && /(水|泉|溪|河|绳|繩|线|線|索|道|路)$/.test(n)) return /winding things/;
  if (w === '股' && /(人|兵|匪|贼|賊|军|軍|敌|敵|人马|人馬)$/.test(n)) return /bands of people/;
  const counts = COUNTED[w];
  if (counts) return counts === true ? CLASSIFIER : counts;
  // Four nouns count only certain things: 四门课 but 四门 "four gates", 五头牛 but 两头 "both ends".
  if (w === '门' && /^([课課炮砲学學亲親技科艺藝]|功课|功課|手艺|手藝|外语|外語|语言|語言|生意|专业|專業)/.test(n)) return CLASSIFIER;
  if (w === '头' && /^([猪豬牛羊驴驢骡騾象狮獅虎肥野蒜]|老虎|大象|毛驴|毛驢|奶牛|水牛|黄牛|黃牛|牲口)/.test(n)) return CLASSIFIER;
  if (w === '口' && HAN.test(n)) return /(人|井|锅|鍋|钟|鐘|猪|豬|箱|箱子|棺材|棺木|刀|剑|劍|缸)$/.test(n) ? /things with mouths/ : /bites or mouthfuls/;
  if (w === '笔' && /^([钱錢款账賬帐帳债債费費财財银銀]|生意|买卖|買賣|交易)/.test(n)) return /sum of money/;
  return null;
}

/**
 * `entries` (already ordered for the reading on screen) with the meaning meant here in front. Entries of other readings and other
 * words keep their place, and a page in the other spelling settles which word it is by itself (鬆 is never the pine).
 */
export function leadSense(entries: DictEntry[], around: Around = {}): DictEntry[] {
  const lead = entries[0];
  if (!lead) return entries;
  const { prev, next, part } = around;
  const placed = prev !== undefined || next !== undefined;
  const p = prev ?? '', n = next ?? '';
  if (placed && !part) {
    // 张先生, 姓马: the surname.
    if (SURNAMES.has(lead.simp) && (TITLE.test(n) || p === '姓' || (NAMED_ALONE.has(lead.simp) && (p === '、' || n === '、')))) {
      const at = entries.findIndex((e) => same(e, lead) && /^[A-Z]/.test(e.pinyin) && e.defs.some((d) => /\bsurname\b/i.test(d)));
      if (at >= 0) {
        // (On a row of its own, for "Zhou Dynasty" stands on the same one, and a surname never leads a row with more to say.)
        const e = entries[at], own = (d: string) => /\bsurname\b/i.test(d);
        const rest = e.defs.filter((d) => !own(d));
        return [{ ...e, defs: e.defs.filter(own) }, ...entries.slice(0, at), ...(rest.length ? [{ ...e, defs: rest }] : []), ...entries.slice(at + 1)];
      }
    }
    const counted = countingSense(lead.simp, p, n);
    const e = counted && first(lead, counted);
    if (e) return put(entries, 0, e);
  }
  if (part && KEEP_IN_WORDS.has(lead.simp)) return entries;
  for (const r of RULES[`${lead.simp} ${lead.pinyin.toLowerCase()}`] ?? []) {
    if ((r.prev || r.next) && !placed) continue;
    if ((r.prev && !r.prev.test(p)) || (r.next && !r.next.test(n))) continue;
    const at = entries.findIndex((e) => same(e, lead) && (!r.trad || e.trad === r.trad) && e.defs.some((d) => r.lead.test(d)));
    const e = at < 0 ? null : first(entries[at], r.lead);
    if (!e) { if (r.trad) continue; return entries; }
    return part && CLASSIFIER.test(e.defs[0]) ? entries : put(entries, at, e);
  }
  return entries;
}
