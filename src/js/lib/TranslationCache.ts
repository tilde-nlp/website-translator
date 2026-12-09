
import { ITranslation } from '../interfaces/services/websiteService/ITranslation'

let CACHE:{[key:string]:ITranslation} = {}

export default class TranslationCache {
  public get (key:string, language:string):ITranslation {
    return CACHE[`${language}-${key}`]
  }

  public set (key:string, language:string, value:ITranslation) {
    CACHE[`${language}-${key}`] = { ...value }
  }

  public clear () {
    CACHE = {}
  }
}
