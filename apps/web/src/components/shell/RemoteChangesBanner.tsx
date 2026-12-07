import { useChangesPoller } from "@/lib/changes-poller";
import { Alert, Button } from "antd";

interface RemoteChangesBannerProps {
  visible: boolean;
  onRefresh: () => void;
}

/** 远端增量变更提示条（v2.0 M17）：脏表单存在时不静默覆盖用户输入，提示用户手动刷新。 */
function RemoteChangesBanner({ visible, onRefresh }: RemoteChangesBannerProps) {
  if (!visible) return null;
  return (
    <div className="shrink-0" data-testid="remote-changes-banner">
      <Alert
        banner
        type="info"
        showIcon
        title="远端有新变更，点击刷新"
        action={
          <Button size="small" type="link" onClick={onRefresh} data-testid="btn-refresh-remote">
            立即刷新
          </Button>
        }
      />
    </div>
  );
}

/** 挂载增量游标轮询并在有未保存脏表单时展示远端变更提示条。 */
export function RemoteChangesNotifier() {
  const { hasRemoteChanges, refreshNow } = useChangesPoller();
  return <RemoteChangesBanner visible={hasRemoteChanges} onRefresh={() => void refreshNow()} />;
}
