/**
 * Book price screens — source checks: every write sits behind distribution:manage, one lock, nothing
 * typed for one year or class reaches another, and the money shown to a section says it is information only.
 */
import { readFileSync } from "fs";
import path from "path";

const read = (file: string) =>
  readFileSync(path.join(__dirname, "../../../app/src", file), "utf8").replace(/\r\n/g, "\n");
const screen = (name: string) => read(`screens/distribution/Distribution${name}.tsx`);

const prices = screen("PricesScreen");
const card = screen("PriceCard");
const form = screen("PriceForm");
const amount = screen("AmountCard");

describe("book prices", () => {
  test("every write is behind distribution:manage", () => {
    expect(prices).toContain('const canManage = can("distribution:manage");');
    expect(prices).toContain("const canCopy = canManage && !!next && !next.hasPrices && classes.some((c) => c.rowCount > 0);");
    expect(prices).toContain("{canCopy && next ? (");
    expect(prices).toMatch(/\{canManage \? \(\s*<Card>\s*<H2>\{STR\.dstPriceNew\}/);
    expect(card).toContain("{canManage && !editing ? (");
    expect(card).toContain("{canManage && editing ? (");
    expect(card).toContain("{row.used ? null : (");
  });

  test("one lock; switching off, deleting and copying ask first", () => {
    expect((prices + card).match(/makeSubmitLock\(\)/g)).toHaveLength(1);
    for (const ask of ["dstPriceSwitchOffAsk", "dstPriceDeleteAsk", "dstPriceCopyAsk"]) {
      expect(prices).toContain(`STR.${ask}`);
    }
  });

  test("the list and what is typed belong to one year and class", () => {
    expect(prices).toContain("<PriceList key={`${home.yearId}|${cls.classLevel}`}");
    expect(prices).toContain("useFocusEffect(reload);");
    expect(prices).toContain("useFocusEffect(reloadList);");
    expect(prices).toContain("if (!error.networkError) reload();");
    // A row changed by someone else closes the open form.
    expect(card).toContain("draft.version === row.version ? draft : null");
  });

  test("the whole form is sent, an empty price as null", () => {
    expect(prices).toContain("const price = parsePrice(draft.price);");
    expect(prices).toContain("itemKey: draft.itemKey || null,");
    expect(prices).toContain("countForChild: !!draft.itemKey && draft.tick,");
    expect(prices).toContain("version: old?.version ?? null,");
  });

  test("the tick needs a linked item and is preset from it", () => {
    expect(form).toContain("{draft.itemKey ? (");
    expect(form).toContain("find((i) => i.key === itemKey)?.countByDefault ?? false");
  });

  test("reads are null-safe and both lists are paged", () => {
    expect(prices).toContain("q.data?.distributionPriceHome");
    expect(prices).toContain("q.data?.distributionPricesPage?.rows ?? []");
    expect(card).toContain("q.data?.distributionPriceHistoryPage?.rows ?? []");
    expect(prices).toContain("<Pager ");
    expect(card).toContain("<Pager ");
  });

  test("home offers it with distribution:view", () => {
    const home = screen("HomeScreen");
    expect(home).toContain('const priceButton = can("distribution:view") ? (');
    expect(home).toContain('navigation.navigate("DistributionPrices")');
  });
});

describe("the money of a child and a section", () => {
  test("shown only when there is one, and marked as information only", () => {
    expect(screen("ChildScreen")).toContain("{child.amount ? <DistributionAmountCard amount={child.amount} /> : null}");
    const handover = screen("HandoverScreen");
    expect(handover).toContain("account.data?.distributionAccount?.amount;");
    expect(handover).toContain("{amount ? <DistributionAmountCard amount={amount} /> : null}");
    expect(amount).toContain("{STR.dstAmountInfo}");
    expect(read("lib/labels.ts")).toContain('dstAmountInfo: "শুধু তথ্যের জন্য, ফি-তে যোগ হয় না",');
  });

  test("what was typed is kept by the screen, above the gates, per list and per row", () => {
    const top = prices.slice(0, prices.indexOf("<QueryGate"));
    expect(top).toContain("useState<Typed>(");
    expect(prices).toContain("typed.added[listKey] ?? EMPTY_PRICE_DRAFT");
    expect(prices).toContain("draft={typed.edits[row.id]}");
    expect(card).not.toMatch(/useState<[^>]*PriceDraft/);
    expect(card).toContain("linkLocked={row.used}");
  });
});
