/**
 * 概念库 feature 公共门面（红线 5b：跨 feature 只允许经本入口导入，禁深导私有文件）。
 * 仅导出被其他 feature 消费的符号；组合根（App.tsx）不受此约束。
 */
export { CertifiedConceptDetail } from "./CertifiedConceptDetail";
export {
  CreateConceptDialog,
  type CreateConceptInitialEvidence,
} from "./CreateConceptDialog";
export { ConceptTypeSelectField, useConceptTypesQuery } from "./ConceptTypeField";
export { DuplicateNameAlert } from "./DuplicateNameAlert";
export { FreshnessDot } from "./FreshnessDot";
export { PendingConceptDetail } from "./PendingConceptDetail";
export { useDetailTileStyle } from "./evidence-line";
export { DetailSectionLabel } from "./ConceptDetailReadSections";
export {
  ChipListEditor,
  KeyPointsEditor,
  PropertiesEditor,
  SummaryField,
  validateAndBuildConceptInput,
  type PropertyRow,
} from "./ConceptFormFields";
