// @vitest-environment happy-dom
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { queryKeys } from "@/lib/query-keys";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  KAFKA_CONCEPT_ID,
  buildKafkaConceptDetail,
  createStaticQueryClient,
  renderWithQueryClient,
  setupDomShims,
} from "./helpers/ui-test-utils";

beforeAll(() => {
  setupDomShims();
});

afterEach(() => {
  cleanup();
});

describe("walkthrough display bug fixes", () => {
  it("renders the concept free-body section label once", () => {
    const client = createStaticQueryClient();
    client.setQueryData(
      queryKeys.conceptDetail(KAFKA_CONCEPT_ID),
      buildKafkaConceptDetail({
        freeBodyMarkdown: "## 说明与思考\n自由正文只读预览。",
      }),
    );

    const html = renderWithQueryClient(
      client,
      <CertifiedConceptDetail
        conceptId={KAFKA_CONCEPT_ID}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenDocument={() => undefined}
        onOpenInGraph={() => undefined}
        onBackToOrigin={() => undefined}
      />,
    );
    const freeBody = html.match(
      /<section[^>]*data-testid="free-body-readonly"[\s\S]*?<\/section>/,
    )?.[0];

    expect(freeBody).toContain("说明与思考");
    expect(freeBody?.match(/说明与思考/g)).toHaveLength(1);
    expect(freeBody).toContain("自由正文只读预览。");
  });
});
