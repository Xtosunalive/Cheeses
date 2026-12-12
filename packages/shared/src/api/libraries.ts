import { z } from "zod";

export const LibraryEntrySchema = z.strictObject({
  id: z.string().min(1),
  display_name: z.string().min(1).max(80),
  root_path: z.string().min(1),
  last_opened_at: z.string().nullable(),
});
export type LibraryEntry = z.infer<typeof LibraryEntrySchema>;

export const ListLibrariesResponseSchema = z.strictObject({
  active_library_id: z.string().nullable(),
  libraries: z.array(LibraryEntrySchema),
});
export type ListLibrariesResponse = z.infer<typeof ListLibrariesResponseSchema>;

export const RegisterLibraryRequestSchema = z.strictObject({
  root_path: z.string().trim().min(1, "知识库目录路径不能为空").max(1024),
  display_name: z.string().trim().min(1).max(80).optional(),
  activate: z.boolean().optional(),
});
export type RegisterLibraryRequest = z.infer<typeof RegisterLibraryRequestSchema>;

export const RegisterLibraryResponseSchema = z.strictObject({
  library: LibraryEntrySchema,
  active_library_id: z.string().nullable(),
});
export type RegisterLibraryResponse = z.infer<typeof RegisterLibraryResponseSchema>;

export const SwitchLibraryResponseSchema = z.strictObject({
  active_library_id: z.string().min(1),
  library: LibraryEntrySchema,
});
export type SwitchLibraryResponse = z.infer<typeof SwitchLibraryResponseSchema>;

export const UpdateLibraryRequestSchema = z.strictObject({
  display_name: z.string().trim().min(1, "显示名不能为空").max(80),
});
export type UpdateLibraryRequest = z.infer<typeof UpdateLibraryRequestSchema>;

export const UpdateLibraryResponseSchema = z.strictObject({
  library: LibraryEntrySchema,
});
export type UpdateLibraryResponse = z.infer<typeof UpdateLibraryResponseSchema>;

export const DeleteLibraryResponseSchema = z.strictObject({
  removed_id: z.string().min(1),
  active_library_id: z.string().nullable(),
});
export type DeleteLibraryResponse = z.infer<typeof DeleteLibraryResponseSchema>;
