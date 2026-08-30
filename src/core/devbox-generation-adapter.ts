import { join } from 'node:path'
import type { DevboxProfileStore } from './devbox-profile-store'
import { devboxSyncRequests } from './devbox-orchestrator-actions'
import { DevboxSyncSupervisor } from '../sync/devbox-sync-supervisor'
import {
  DevboxWorkspaceGenerationManager,
  type DevboxGenerationSync,
  type DevboxWorkspaceGeneration
} from '../sync/devbox-workspace-generation-manager'
import type { DevboxGenerationAdapter as DevboxGenerationAdapterContract } from './devbox-orchestrator-types'

export type DevboxGenerationAdapterOptions = {
  profileId: string
  profileStore: DevboxProfileStore
  generationsRoot: string
  env?: NodeJS.ProcessEnv
  syncSupervisor?: DevboxGenerationSync | (() => DevboxGenerationSync)
}

export class DevboxGenerationAdapter implements DevboxGenerationAdapterContract {
  private readonly options: DevboxGenerationAdapterOptions
  private manager: DevboxWorkspaceGenerationManager | null = null

  constructor(options: DevboxGenerationAdapterOptions) {
    this.options = options
  }

  async createGeneration(options: { leaseOwnerId: string }): Promise<DevboxWorkspaceGeneration> {
    const manager = this.getManager()
    return manager.createGeneration({ leaseOwnerId: options.leaseOwnerId })
  }

  private getManager(): DevboxWorkspaceGenerationManager {
    if (this.manager) {
      return this.manager
    }
    const loaded = this.options.profileStore.loadProfile(this.options.profileId)
    if (loaded.status !== 'loaded') {
      throw new Error(`Devbox profile ${this.options.profileId} is not available.`)
    }
    const supervisor =
      typeof this.options.syncSupervisor === 'function'
        ? this.options.syncSupervisor()
        : this.options.syncSupervisor ??
          DevboxSyncSupervisor.forProfile({
            profileId: loaded.profile.id,
            requests: devboxSyncRequests(loaded.profile),
            enabled: true,
            env: this.options.env
          })
    this.manager = new DevboxWorkspaceGenerationManager({
      sourceRoot: loaded.profile.roots.localRoot,
      generationsRoot: join(this.options.generationsRoot, loaded.profile.id),
      sync: supervisor
    })
    return this.manager
  }
}
