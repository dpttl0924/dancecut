import { afterEach, describe, expect, it } from 'vitest'
import { activateWorkspace, createProject, useProject } from './useProject'
import { playbackClock } from '../lib/playbackClock'

afterEach(() => activateWorkspace('compare'))
describe('獨立工具工作區', () => {
  it('各 store 的版面、預備拍與背景更新互相獨立', async () => {
    const first = createProject(), second = createProject()
    first.getState().setAspect('1:1')
    first.getState().setCountIn({ enabled: true, beats: 16 })
    await Promise.resolve().then(() => first.setState({ tempoMessage: '背景分析完成' }))
    expect(second.getState().aspect).toBe('9:16')
    expect(second.getState().countIn.enabled).toBe(false)
    expect(second.getState().tempoMessage).toBe('')
    expect(first.getState().tempoMessage).toBe('背景分析完成')
  })
  it('切換工具保留各自設定，停止播放，還原對應播放位置', () => {
    activateWorkspace('compare')
    useProject.setState({ aspect: '1:1', currentMs: 1234, playing: true })
    const compare = useProject.getState()
    activateWorkspace('music')
    expect(compare.countIn).not.toBe(useProject.getState().countIn)
    expect(useProject.getState().mode).toBe('overlay')
    useProject.getState().setAspect('16:9')
    activateWorkspace('compare')
    expect(useProject.getState().playing).toBe(false)
    expect(useProject.getState().aspect).toBe('1:1')
    expect(playbackClock.currentMs).toBe(1234)
  })
})
