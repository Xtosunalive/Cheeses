import type {
  DeleteLibraryResponse,
  ListLibrariesResponse,
  MountDemoLibraryResponse,
  RegisterLibraryRequest,
  RegisterLibraryResponse,
  SwitchLibraryResponse,
  UpdateLibraryRequest,
  UpdateLibraryResponse,
} from "@cheeses/shared";
import type { LibraryRegistry } from "../../core/library-registry.js";

/**
 * 多知识库注册、热切换与内置只读示例库挂载门面（v3.4 / v3.16 / Rule 8b-1）。
 */
export class LibraryControlService {
  constructor(
    private readonly registry: LibraryRegistry,
    private readonly switchRuntime: (targetId: string) => Promise<SwitchLibraryResponse>,
    private readonly mountDemoRuntime: () => Promise<MountDemoLibraryResponse>,
  ) {}

  list(): ListLibrariesResponse {
    return this.registry.getState();
  }

  async mountDemo(): Promise<MountDemoLibraryResponse> {
    return this.mountDemoRuntime();
  }

  async register(input: RegisterLibraryRequest): Promise<RegisterLibraryResponse> {
    const entry = this.registry.registerLibrary(input.root_path, input.display_name, false);
    if (input.activate) {
      try {
        const switched = await this.switchRuntime(entry.id);
        return {
          library: switched.library,
          active_library_id: switched.active_library_id,
        };
      } catch (err) {
        try {
          this.registry.removeLibrary(entry.id);
        } catch {
          // 回滚清理失败时不掩盖原始切库/初始化错误
        }
        throw err;
      }
    }
    return {
      library: entry,
      active_library_id: this.registry.getState().active_library_id,
    };
  }

  async switchTo(id: string): Promise<SwitchLibraryResponse> {
    return this.switchRuntime(id);
  }

  update(id: string, input: UpdateLibraryRequest): UpdateLibraryResponse {
    const library = this.registry.updateLibrary(id, { display_name: input.display_name });
    return { library };
  }

  remove(id: string): DeleteLibraryResponse {
    return this.registry.removeLibrary(id);
  }
}
