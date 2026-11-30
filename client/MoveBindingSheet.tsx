import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { Binding, Connection, Snapshot } from "../shared/contracts";
import { providerIdFor } from "../shared/providerId";
import { availableConnections, type AgentDescriptor } from "./derive";
import { protocolLabel } from "./format";
import { Badge, Btn, EmptyState, Notice, Sheet, useLayout, useTokens, useTr } from "./ui";

/**
 * Pick the connection an agent should use instead. The provider ID follows the
 * new connection's name; Paseo profiles that use the old ID are moved with it.
 */
export function MoveBindingSheet({
  snapshot,
  agent,
  from,
  binding,
  pending,
  onMove,
  onClose,
}: {
  snapshot: Snapshot;
  agent: AgentDescriptor;
  from: Connection;
  binding: Binding;
  pending: boolean;
  onMove: (to: Connection) => void;
  onClose: () => void;
}) {
  const { theme, compact } = useLayout();
  const { tr } = useTr();
  const t = useTokens(theme, compact);
  const candidates = availableConnections(snapshot, agent.id);
  const id = providerIdFor(agent.id, from.slug);
  return (
    <Sheet
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={tr(`切换 ${agent.label} 的连接`, `Switch the connection of ${agent.label}`)}
      icon={<Icon name="ArrowLeftRight" size={18} color={theme.colors.accent} />}
      footer={<Btn label={tr("取消", "Cancel")} onPress={onClose} />}
      testID="ppm-move-binding-sheet"
    >
      <Notice tone="accent" title={tr(`当前：${from.name}（${id}）`, `Current: ${from.name} (${id})`)}>
        {tr(
          "切换后 Provider ID 随新连接的名称改变，引用旧 ID 的 Agent Profile 会在同一次保存中自动改用新 ID。已有会话仍记录旧 ID，恢复时会提示 provider 不可用。新连接上没有的模型会取消选择。",
          "After the switch the provider ID follows the new connection's name, and agent profiles that use the old ID move to the new one in the same save. Existing sessions keep the old ID and report the provider as unavailable when resumed. Models the new connection does not offer are deselected.",
        )}
      </Notice>
      {candidates.length ? (
        <View style={{ gap: 6 }}>
          {candidates.map((connection) => {
            const known = new Set(connection.models.map((model) => model.id));
            const kept = binding.selected.filter((model) => known.has(model)).length;
            return (
              <View
                key={connection.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 9,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  padding: 10,
                }}
              >
                <Icon name="Server" size={15} color={theme.colors.foregroundMuted} />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <Text style={t.bodyStrong} numberOfLines={1}>
                      {connection.name}
                    </Text>
                    <Badge label={protocolLabel(connection.protocol)} />
                    {!connection.hasKey ? <Badge tone="warning" label={tr("无密钥", "No key")} /> : null}
                  </View>
                  <Text style={t.mono} numberOfLines={1}>
                    {providerIdFor(agent.id, connection.slug)}
                  </Text>
                  <Text style={[t.tiny, kept < binding.selected.length ? { color: theme.colors.statusWarning } : null]}>
                    {tr(
                      `保留 ${kept} / ${binding.selected.length} 个已选模型`,
                      `Keeps ${kept} of ${binding.selected.length} selected models`,
                    )}
                  </Text>
                </View>
                <Btn
                  label={tr("切换", "Switch")}
                  size="sm"
                  variant="primary"
                  onPress={() => onMove(connection)}
                  pending={pending}
                  disabled={pending}
                  testID={`ppm-move-to-${connection.id}`}
                />
              </View>
            );
          })}
        </View>
      ) : (
        <EmptyState
          icon="Cable"
          title={tr("没有可切换的连接", "No connection to switch to")}
          description={tr(
            `${agent.label} 可用且尚未添加的连接会出现在这里。请先在连接库新建连接。`,
            `Connections ${agent.label} can use and has not added yet appear here. Create one in the library first.`,
          )}
        />
      )}
    </Sheet>
  );
}
