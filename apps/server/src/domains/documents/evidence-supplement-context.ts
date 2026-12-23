/**
 * v3.7 W5 取材的相邻段语境核验（自 evidence-supplement-qualify 拆出的纯函数）：
 * 同一已验哈希文件中、合格范围之后的段落逐段分类——提及对象/操作、与对象/操作存在
 * 词面重叠（关系不确定保守拦）、以指代/承接词开头，或**段内任意位置**出现句内回指
 * （序数/指示+记录量词、前文指称、提及回看）与质疑/修正线索的段落一律视为与上文
 * 相关或范围不明，整段退回人工对读；标题行同样参与核验；只有能正向判定为独立事务
 * 的普通段落不拦。判定只在本机，发送仍仅完整原段（H1 单条原句，不带上下文）。
 */

/** 相邻段词面重叠判定阈值（与对象/操作的最长公共字串 ≥ 该值视为关系不确定）。 */
const MIN_CONTEXT_OVERLAP_CHARS = 2;

/** 单段扫描上限（性能边界：回指/修正线索与词面重叠只在段首该长度内核验）。 */
const MAX_CONTEXT_SCAN_CHARS = 2000;

/** 指代/承接词开头（封闭语法集）：段落一开头就依附上文，与词面无关。 */
const FOLLOWUP_ANAPHORA_PREFIX_RE =
  /^(?:这|那|此|该|其|上述|以上|如上|上一|前述|同上|因此|所以|因而|由此|据此|可见|综上|总之|换言之|也就是说|换句|但是|但|然而|不过|可是|却|并未|并没有|仍|依然|依旧|后来|随后|之后|复现|再次|重新|结果|最终)/;

/**
 * 句内回指/质疑/修正线索（封闭语法·元话语类，段内任意位置命中即视为与上文相关或
 * 所指范围不明；零行业词/零人名/零样本词句，变更须按验收重测）：
 * - 序数+记录量词（上一条/前一段/头一轮…）天然指向前文条目；
 * - 指示+记录量词/复数（这条/那段/此项/这些…）所指范围不明，保守不给；
 * - 前文指称（上述/前述/如上/同上/综上/上文/前文/此前/先前）；
 * - 提及回看（之前提到/上面写的/刚才那条…；裸时间/方位词「之前」「前面」不命中）；
 * - 非事实/修正/存疑（虚构/编造/杜撰/捏造/臆造/伪造/不实/失实/纯属/玩笑/当真/
 *   更正/勘误/订正/作废/撤回/存疑/不可信/仅供参考）。
 */
const INTRASENTENCE_CONTEXT_RE =
  /(?:上一|前一|头一)(?:[条段则项篇次回轮遍个])|(?:这|那|此)(?:[条段则项篇次回轮遍]|些)|(?:上述|前述|如上|同上|综上|上文|前文|此前|先前)|(?:之前|前面|上面|刚才|刚刚)(?:提|说|写|记|发|聊|讲|那)|虚构|编造|杜撰|捏造|臆造|伪造|不实|失实|纯属|玩笑|当真|更正|勘误|订正|作废|撤回|存疑|不可信|仅供参考/;

/** 两串最长公共连续字串长度（小串；达到重叠阈值即提前返回，边界内限界成本）。 */
function longestCommonSubstringLength(a: string, b: string): number {
  let best = 0;
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) {
      let length = 0;
      while (i + length < a.length && j + length < b.length && a[i + length] === b[j + length]) {
        length += 1;
      }
      if (length > best) {
        best = length;
        if (best >= MIN_CONTEXT_OVERLAP_CHARS) return best;
      }
    }
  }
  return best;
}

/** 相邻段拆分：空行分段；标题行剥离井号后作为独立核验单元（标题也是内容）。 */
function splitContextUnits(followingContext: string): readonly string[] {
  const lines = followingContext.replace(/\r\n/g, "\n").split("\n");
  const units: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length > 0) units.push(current.join("\n"));
    current = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      flush();
      continue;
    }
    const heading = trimmed.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flush();
      units.push(heading[1] ?? "");
      continue;
    }
    current.push(line);
  }
  flush();
  return units;
}

/**
 * 相邻段逐段核验：返回 false = 存在相关、指代或范围不明段（整段退回人工对读）；
 * 返回 true = 全部为可正向判定独立的普通段落（不拦合格段）。
 */
export function followingParagraphsIndependent(
  followingContext: string,
  objectClause: string,
  operation: string,
): boolean {
  for (const unit of splitContextUnits(followingContext)) {
    const bounded = unit.slice(0, MAX_CONTEXT_SCAN_CHARS);
    // 上文相关词：提及对象/操作，或词面重叠（关系不确定保守拦）——整段而非仅段首。
    if (bounded.includes(objectClause) || bounded.includes(operation)) return false;
    if (
      longestCommonSubstringLength(bounded, objectClause) >= MIN_CONTEXT_OVERLAP_CHARS ||
      longestCommonSubstringLength(bounded, operation) >= MIN_CONTEXT_OVERLAP_CHARS
    ) {
      return false;
    }
    // 指代/承接词开头：依附上文，整段退回。
    if (FOLLOWUP_ANAPHORA_PREFIX_RE.test(bounded.trim())) return false;
    // 句内回指/质疑/修正（任意位置，含段首修饰成分包裹与旧 200 字窗口之外）。
    if (INTRASENTENCE_CONTEXT_RE.test(bounded)) return false;
  }
  return true;
}
