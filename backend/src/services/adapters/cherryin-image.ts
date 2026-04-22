/**
 * CherryIN 图片生成 Adapter
 * 支持 cherryIN 聚合 API 服务的多种端点类型
 * Base URL: https://open.cherryin.ai/
 * 端点类型通过 record.endpoint 或 config.endpoint 指定
 *
 * 支持的端点类型:
 * - openai: 标准 OpenAI /v1/images/generations 格式
 * - openai-response: OpenAI Responses API /v1/responses 格式
 * - gemini: Google Gemini generateContent 格式
 * - anthropic: Anthropic Claude /v1/messages 格式
 * - qwen: 通义千问(阿里百炼)格式
 *
 * 认证: Bearer Token (Authorization: Bearer <token>)
 */
import type {
  ImageProviderAdapter,
  ProviderRequest,
  AIConfig,
  ImageGenerationRecord,
  ImageGenResponse,
  ImagePollResponse,
} from './types'
import { joinProviderUrl } from './url'
import { parseDataUrl } from '../../utils/storage.js'

export type CherryINEndpoint = 'openai' | 'openai-response' | 'gemini' | 'anthropic' | 'qwen'

export interface CherryINConfig extends AIConfig {
  endpoint?: CherryINEndpoint
  queryEndpoint?: string
  pollEndpoint?: string
}

export class CherryINImageAdapter implements ImageProviderAdapter {
  provider = 'cherryin'

  /**
   * 根据端点类型构建对应的请求
   */
  buildGenerateRequest(config: CherryINConfig, record: ImageGenerationRecord): ProviderRequest {
    const endpoint = (record as any).endpoint || config.endpoint || 'openai'

    switch (endpoint) {
      case 'openai-response':
        return this.buildOpenAIResponseRequest(config, record)
      case 'gemini':
        return this.buildGeminiRequest(config, record)
      case 'anthropic':
        return this.buildAnthropicRequest(config, record)
      case 'qwen':
        return this.buildQwenRequest(config, record)
      case 'openai':
      default:
        return this.buildOpenAIRequest(config, record)
    }
  }

  /**
   * OpenAI 标准格式 /v1/images/generations
   */
  private buildOpenAIRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const size = record.size || '1024x1024'

    const body: any = {
      model: record.model || config.model || 'dall-e-3',
      prompt: record.prompt,
      n: 1,
      size,
      response_format: 'url',
    }

    if (record.referenceImages) {
      try {
        const refs = JSON.parse(record.referenceImages)
        if (refs.length > 0) {
          body.prompt = this.mergeReferenceImages(record.prompt, refs) || record.prompt
        }
      } catch {}
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/images/generations'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  /**
   * OpenAI Responses API 格式 /v1/responses
   * 用于 gpt-image-1 等新模型
   */
  private buildOpenAIResponseRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const size = record.size || '1024x1024'

    const body: any = {
      model: record.model || config.model || 'gpt-image-1',
      input: {
        prompt: record.prompt,
      },
      response_format: {
        type: 'image',
      },
    }

    if (size && size !== '1024x1024') {
      body.size = size
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/responses'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  /**
   * Google Gemini 格式 /v1beta/models/{model}:generateContent
   */
  private buildGeminiRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const modelName = record.model || config.model || 'gemini-2.0-flash-preview'
    const model = modelName.startsWith('models/') ? modelName : `models/${modelName}`

    const parts: any[] = []
    if (record.referenceImages) {
      try {
        const refs = JSON.parse(record.referenceImages)
        for (const ref of refs) {
          const parsed = parseDataUrl(String(ref || ''))
          if (parsed) {
            parts.push({
              inlineData: {
                mimeType: parsed.mimeType,
                data: parsed.data,
              },
            })
          }
        }
      } catch {}
    }
    parts.push({ text: record.prompt || 'Generate an image' })

    const body = {
      contents: [{
        parts,
      }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: this.parseImageConfig(record.size),
      },
    }

    const url = new URL(joinProviderUrl(config.baseUrl, '/v1beta', `/${model}:generateContent`))
    url.searchParams.set('key', config.apiKey)

    return {
      url: url.toString(),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  /**
   * Anthropic Claude 格式 /v1/messages
   * 注意: Claude 原生不支持图片生成，这里作为扩展支持某些聚合服务
   */
  private buildAnthropicRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const body: any = {
      model: record.model || config.model || 'claude-3-5-sonnet',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: record.prompt,
            },
          ],
        },
      ],
      max_tokens: 1024,
    }

    if (record.referenceImages) {
      try {
        const refs = JSON.parse(record.referenceImages)
        for (const ref of refs) {
          const parsed = parseDataUrl(String(ref || ''))
          if (parsed) {
            body.messages[0].content.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: parsed.mimeType,
                data: parsed.data,
              },
            })
          }
        }
      } catch {}
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/messages'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body,
    }
  }

  /**
   * 通义千问(阿里百炼)格式
   * API 格式: /api/v1/services/aigc/image-generation/generation
   */
  private buildQwenRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const size = this.normalizeQwenSize(record.size)

    const body: any = {
      model: record.model || 'qwen-image',
      input: {
        messages: [
          {
            role: 'user',
            content: [{ text: record.prompt }],
          },
        ],
      },
      parameters: {
        size,
        n: 1,
        negative_prompt: '',
        prompt_extend: true,
        watermark: false,
        seed: Math.floor(Math.random() * 2147483647),
      },
    }

    if (record.referenceImages) {
      try {
        const refs = JSON.parse(record.referenceImages)
        if (refs.length > 0) {
          body.input.messages[0].content.push({
            image: refs[0],
          })
        }
      } catch {}
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/api/v1', '/services/aigc/image-generation/generation'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
        'X-DashScope-Async': 'enable',
      },
      body,
    }
  }

  parseGenerateResponse(result: any): ImageGenResponse {
    if (result.error) {
      throw new Error(result.error.message || result.error.error?.message || 'API error')
    }

    if (result.task_id || result.id) {
      return { isAsync: true, taskId: result.task_id || result.id }
    }

    const imageUrl = this.extractImageUrl(result)
    if (imageUrl) {
      return { isAsync: false, imageUrl }
    }

    const b64 = this.extractImageBase64(result)
    if (b64) {
      return { isAsync: false, imageUrl: undefined }
    }

    if (result.status === 'pending' || result.status === 'processing') {
      return { isAsync: true, taskId: result.task_id }
    }

    throw new Error('No image URL or task_id in response')
  }

  buildPollRequest(config: CherryINConfig, taskId: string): ProviderRequest {
    const endpoint = config.endpoint || 'openai'

    if (endpoint === 'qwen') {
      return {
        url: joinProviderUrl(config.baseUrl, '/api/v1', `/tasks/${taskId}`),
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: undefined,
      }
    }

    if (endpoint === 'openai-response') {
      return {
        url: joinProviderUrl(config.baseUrl, '/v1', `/responses/${taskId}`),
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${config.apiKey}`,
        },
        body: undefined,
      }
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', `/images/generations/${taskId}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  parsePollResponse(result: any): ImagePollResponse {
    if (result.status === 'completed' || result.status === 'succeeded') {
      const imageUrl = this.extractImageUrl(result)
      if (imageUrl) {
        return { status: 'completed', imageUrl }
      }
      const b64 = this.extractImageBase64(result)
      if (b64) {
        return { status: 'completed', imageUrl: `data:${b64.mimeType};base64,${b64.data}` }
      }
    }

    if (result.status === 'failed' || result.error) {
      return { status: 'failed', error: result.error?.message || result.message || 'Generation failed' }
    }

    if (result.status === 'PENDING' || result.status === 'RUNNING' || result.status === 'processing') {
      return { status: 'processing' }
    }

    return { status: 'pending' }
  }

  extractImageUrl(result: any): string | null {
    if (result.data?.[0]?.url) {
      return result.data[0].url
    }
    if (result.image_url) {
      return result.image_url
    }
    if (result.output?.choices?.[0]?.message?.content?.[0]?.image) {
      return result.output.choices[0].message.content[0].image
    }
    if (result.output?.image_url) {
      return result.output.image_url
    }
    if (result.url) {
      return result.url
    }
    if (result.result?.output?.image_url) {
      return result.result.output.image_url
    }
    if (result.generations?.[0]?.image_url) {
      return result.generations[0].image_url
    }
    return null
  }

  extractImageBase64(result: any): { data: string; mimeType: string } | null {
    if (result.data?.[0]?.b64_json) {
      return { data: result.data[0].b64_json, mimeType: 'image/png' }
    }

    const parts = result.candidates?.[0]?.content?.parts || result.output?.choices?.[0]?.message?.content || []
    for (const part of Array.isArray(parts) ? parts : [parts]) {
      if (part.inlineData || part.inline_data) {
        const inline = part.inlineData || part.inline_data
        return {
          data: inline.data,
          mimeType: inline.mimeType || inline.mime_type || 'image/png',
        }
      }
    }

    return null
  }

  private mergeReferenceImages(prompt: string | null | undefined, referenceImages: string[]): string {
    if (!prompt || referenceImages.length === 0) return prompt || ''
    return `[Reference images attached]\n${prompt}`
  }

  private parseImageConfig(size: string | null | undefined): { aspectRatio?: string; imageSize?: string } {
    if (!size) return { aspectRatio: '16:9', imageSize: '1K' }
    const [w, h] = size.split('x').map(Number)
    if (!w || !h) return { aspectRatio: '16:9', imageSize: '1K' }
    const gcd = this.gcd(w, h)
    const aspectRatio = `${w / gcd}:${h / gcd}`
    let imageSize = '1K'
    if (w >= 2048) imageSize = '4K'
    else if (w >= 1024) imageSize = '2K'
    return { aspectRatio, imageSize }
  }

  private normalizeQwenSize(size: string | null | undefined): string {
    const s = size || '1280*1280'
    const [w, h] = s.split('x').map(Number)
    if (w && h) {
      const aspect = w / h
      if (aspect > 1.7) return '1696*960'
      if (aspect < 0.8) return '960*1696'
      return '1280*1280'
    }
    return '1280*1280'
  }

  private gcd(a: number, b: number): number {
    return b === 0 ? a : this.gcd(b, a % b)
  }
}
