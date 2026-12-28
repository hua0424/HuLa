import { normalizeDeploymentKey } from '@/config/deployment'
import { SessionEpochStaleError } from '@/platform/contracts/http'
import type {
  ListRoomMessagesParams,
  LocalAttachmentRecord,
  LocalContactRecord,
  LocalMessageRecord,
  LocalOutboxRecord,
  LocalReadPositionRecord,
  LocalRoomRecord,
  StoragePort,
  StorageScope
} from '@/platform/contracts/storage'
import { defaultNativeBridge, type NativeBridge, normalizeNativeError } from '@/platform/native/tauriInvoke'
import type { SessionEpochController } from '@/platform/sessionEpoch'

interface NativeSessionScopeState {
  active: boolean
  sessionEpoch: number
  deploymentKey: string | null
  accountId: string | null
}

export interface CreateTauriStoragePortOptions {
  sessionEpoch: SessionEpochController
  bridge?: NativeBridge
}

export function createTauriStoragePort(options: CreateTauriStoragePortOptions): StoragePort {
  const bridge = options.bridge ?? defaultNativeBridge

  const callScoped = async <T>(command: string, epoch: number, args: Record<string, unknown> = {}): Promise<T> => {
    options.sessionEpoch.assertCurrent(epoch, command)
    try {
      const result = await bridge.invoke<T>(command, { ...args, sessionEpoch: epoch })
      options.sessionEpoch.assertCurrent(epoch, `${command}.after`)
      return result
    } catch (error) {
      throw normalizeNativeError(error, epoch, options.sessionEpoch.current)
    }
  }

  return {
    async openScope(scope: StorageScope): Promise<void> {
      options.sessionEpoch.assertCurrent(scope.sessionEpoch, 'v2_storage.openScope')
      // 原生 SQLite 的打开与迁移只能由 AuthPort 经 Rust `v2_session_activate` 原子完成；
      // 此处仅做只读强校验，遇未激活、epoch 失配或部署/账号不一致直接拒绝，绝不隐式重激活或清空 token。
      let state: NativeSessionScopeState
      try {
        state = await bridge.invoke<NativeSessionScopeState>('v2_session_get_state')
      } catch (error) {
        throw normalizeNativeError(error, scope.sessionEpoch, options.sessionEpoch.current)
      }
      options.sessionEpoch.assertCurrent(scope.sessionEpoch, 'v2_storage.openScope.after')

      if (!state.active || state.sessionEpoch !== scope.sessionEpoch) {
        throw new SessionEpochStaleError(scope.sessionEpoch, state.sessionEpoch, 'v2_storage.openScope')
      }

      const expectedDeployment = normalizeDeploymentKey(scope.deploymentKey)
      const activeDeployment = state.deploymentKey ? normalizeDeploymentKey(state.deploymentKey) : null
      if (activeDeployment !== expectedDeployment || state.accountId !== scope.accountId) {
        throw new Error(
          `STORAGE_SCOPE_MISMATCH: active session (${activeDeployment ?? 'none'}, ${state.accountId ?? 'none'}) != requested (${expectedDeployment}, ${scope.accountId})`
        )
      }
    },

    async closeScope(_sessionEpoch: number): Promise<void> {
      // 关闭与释放 SQLite 连接由 `v2_session_invalidate` 统一执行
    },

    async upsertRooms(rooms: LocalRoomRecord[], epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_upsert_rooms', epoch, { rooms })
    },

    async listRooms(epoch: number): Promise<LocalRoomRecord[]> {
      return await callScoped<LocalRoomRecord[]>('v2_storage_list_rooms', epoch)
    },

    async deleteRoom(roomId: string, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_delete_room', epoch, { roomId })
    },

    async upsertMessages(messages: LocalMessageRecord[], epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_upsert_messages', epoch, { messages })
    },

    async listRoomMessages(params: ListRoomMessagesParams, epoch: number): Promise<LocalMessageRecord[]> {
      return await callScoped<LocalMessageRecord[]>('v2_storage_list_room_messages', epoch, { params })
    },

    async deleteRoomMessagesUpToSeq(roomId: string, maxSeqInclusive: string, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_delete_room_messages_up_to_seq', epoch, { roomId, maxSeqInclusive })
    },

    async putOutboxItem(item: LocalOutboxRecord, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_put_outbox_item', epoch, { item })
    },

    async removeOutboxItem(clientMessageId: string, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_remove_outbox_item', epoch, { clientMessageId })
    },

    async listOutboxItems(roomId: string | undefined, epoch: number): Promise<LocalOutboxRecord[]> {
      return await callScoped<LocalOutboxRecord[]>('v2_storage_list_outbox_items', epoch, { roomId: roomId ?? null })
    },

    async upsertContacts(contacts: LocalContactRecord[], epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_upsert_contacts', epoch, { contacts })
    },

    async listContacts(epoch: number): Promise<LocalContactRecord[]> {
      return await callScoped<LocalContactRecord[]>('v2_storage_list_contacts', epoch)
    },

    async deleteContact(userId: string, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_delete_contact', epoch, { userId })
    },

    async replaceContacts(contacts: LocalContactRecord[], epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_replace_contacts', epoch, { contacts })
    },

    async upsertReadPosition(roomId: string, readSeq: string, memberEpoch: string, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_upsert_read_position', epoch, { roomId, readSeq, memberEpoch })
    },

    async getReadPosition(roomId: string, epoch: number): Promise<LocalReadPositionRecord | null> {
      return await callScoped<LocalReadPositionRecord | null>('v2_storage_get_read_position', epoch, { roomId })
    },

    async listReadPositions(epoch: number): Promise<LocalReadPositionRecord[]> {
      return await callScoped<LocalReadPositionRecord[]>('v2_storage_list_read_positions', epoch)
    },

    async upsertAttachmentMeta(meta: LocalAttachmentRecord, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_upsert_attachment_meta', epoch, { meta })
    },

    async getAttachmentMeta(attachmentId: string, epoch: number): Promise<LocalAttachmentRecord | null> {
      return await callScoped<LocalAttachmentRecord | null>('v2_storage_get_attachment_meta', epoch, { attachmentId })
    },

    async getMeta(key: string, epoch: number): Promise<string | null> {
      return await callScoped<string | null>('v2_storage_get_meta', epoch, { key })
    },

    async setMeta(key: string, value: string, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_set_meta', epoch, { key, value })
    },

    async deleteMeta(key: string, epoch: number): Promise<void> {
      await callScoped<void>('v2_storage_delete_meta', epoch, { key })
    }
  }
}
