import { VersionedTransaction, Keypair } from '@solana/web3.js';
import { rootLogger } from '../logger';
import type { CreateTokenRequest, BuyTokenRequest, SellTokenRequest, CreateTokenResponse, BuyTokenResponse, SellTokenResponse, PumpTokenMetadata } from './types';

export interface PumpPortalClientOptions {
 apiBase?: string;
 ipfs?: {
 pinataApiKey?: string;
 pinataSecretKey?: string;
 };
}

export class PumpPortalClient {
 private readonly apiBase: string;
 private readonly ipfsConfig?: { pinataApiKey?: string; pinataSecretKey?: string };
 private readonly logger = rootLogger.child('pumpportal');

 constructor(options: PumpPortalClientOptions = {}) {
 this.apiBase = options.apiBase ?? 'https://pumpportal.fun/api';
 this.ipfsConfig = options.ipfs;
 }

 async uploadMetadataToIPFS(metadata: PumpTokenMetadata, imageBase64?: string): Promise<string> {
 if (!this.ipfsConfig?.pinataApiKey || !this.ipfsConfig?.pinataSecretKey) {
 throw new Error('IPFS upload requires Pinata credentials (set PINATA_API_KEY and PINATA_SECRET_KEY)');
 }

 const FormData = require('form-data');
 const fetch = require('node-fetch');

 let imageUrl = metadata.image;
 if (imageBase64 && imageBase64.startsWith('data:')) {
 const base64Data = imageBase64.split(',')[1];
 const mimeMatch = imageBase64.match(/^data:([^;]+);/);
 const mime = mimeMatch?.[1] ?? 'image/png';
 const buffer = Buffer.from(base64Data ?? '', 'base64');

 const formData = new FormData();
 formData.append('file', buffer, { filename: 'token.png', contentType: mime });

 const imgRes = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
 method: 'POST',
 headers: {
 pinata_api_key: this.ipfsConfig.pinataApiKey,
 pinata_secret_api_key: this.ipfsConfig.pinataSecretKey,
 ...formData.getHeaders(),
 },
 body: formData,
 });

 if (!imgRes.ok) throw new Error('Pinata image upload failed: ' + await imgRes.text());
 const imgData = await imgRes.json();
 imageUrl = 'https://ipfs.io/ipfs/' + imgData.IpfsHash;
 this.logger.info('Uploaded image to IPFS', { url: imageUrl });
 }

 const metadataJson = {
 name: metadata.name,
 symbol: metadata.symbol,
 description: metadata.description,
 image: imageUrl,
 twitter: metadata.twitter,
 telegram: metadata.telegram,
 website: metadata.website,
 };

 const jsonRes = await fetch('https://api.pinata.cloud/pinning/pinJSONToIPFS', {
 method: 'POST',
 headers: {
 'Content-Type': 'application/json',
 pinata_api_key: this.ipfsConfig.pinataApiKey,
 pinata_secret_api_key: this.ipfsConfig.pinataSecretKey,
 },
 body: JSON.stringify({ pinataContent: metadataJson }),
 });

 if (!jsonRes.ok) throw new Error('Pinata metadata upload failed: ' + await jsonRes.text());
 const jsonData = await jsonRes.json();
 const metadataUri = 'https://ipfs.io/ipfs/' + jsonData.IpfsHash;
 this.logger.info('Uploaded metadata to IPFS', { uri: metadataUri });
 return metadataUri;
 }

 async createToken(req: CreateTokenRequest): Promise<{ tx: VersionedTransaction; mint: string }> {
 const fetch = require('node-fetch');
 
 let metadataUri = req.ipfsUri;
 if (!metadataUri && this.ipfsConfig) {
 const metadata: PumpTokenMetadata = {
 name: req.name,
 symbol: req.symbol,
 description: req.description,
 image: 'https://via.placeholder.com/512',
 twitter: req.twitter,
 telegram: req.telegram,
 website: req.website,
 };
 metadataUri = await this.uploadMetadataToIPFS(metadata);
 }

 const mintKeypair = Keypair.generate();
 const payload = {
 publicKey: req.publicKey,
 action: 'create',
 tokenMetadata: {
 name: req.name,
 symbol: req.symbol,
 uri: metadataUri ?? '',
 },
 mint: req.mint ?? mintKeypair.publicKey.toBase58(),
 denominatedInSol: 'true',
 amount: req.initialBuyAmount ?? 0,
 slippage: (req.slippageBps ?? 500) / 100,
 priorityFee: 0.0001,
 pool: 'pump',
 };

 this.logger.debug('Requesting create-token transaction', { name: req.name, symbol: req.symbol });

 const res = await fetch(this.apiBase + '/trade-local', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify(payload),
 });

 if (!res.ok) {
 const error = await res.text();
 throw new Error('PumpPortal create-token failed: ' + error);
 }

 const data: CreateTokenResponse = await res.json();
 const txBuffer = Buffer.from(data.transaction, 'base64');
 const tx = VersionedTransaction.deserialize(txBuffer);
 this.logger.info('Built create-token transaction', { mint: data.mint, size: txBuffer.length });
 return { tx, mint: data.mint ?? payload.mint };
 }

 async buyToken(req: BuyTokenRequest): Promise<VersionedTransaction> {
 const fetch = require('node-fetch');
 
 const payload = {
 publicKey: req.publicKey,
 action: 'buy',
 mint: req.mint,
 denominatedInSol: 'true',
 amount: req.amount,
 slippage: (req.slippageBps ?? 500) / 100,
 priorityFee: req.priorityFee ? req.priorityFee / 1e6 : 0.0001,
 pool: 'pump',
 };

 this.logger.debug('Requesting buy transaction', { mint: req.mint, amount: req.amount });

 const res = await fetch(this.apiBase + '/trade-local', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify(payload),
 });

 if (!res.ok) {
 const error = await res.text();
 throw new Error('PumpPortal buy-token failed: ' + error);
 }

 const data: BuyTokenResponse = await res.json();
 const txBuffer = Buffer.from(data.transaction, 'base64');
 const tx = VersionedTransaction.deserialize(txBuffer);
 this.logger.debug('Built buy transaction', { size: txBuffer.length });
 return tx;
 }

 async sellToken(req: SellTokenRequest): Promise<VersionedTransaction> {
 const fetch = require("node-fetch");
 const payload = { publicKey: req.publicKey, action: "sell", mint: req.mint, denominatedInSol: "false", amount: req.amount, slippage: (req.slippageBps ?? 500) / 100, priorityFee: req.priorityFee ? req.priorityFee / 1e6 : 0.0001, pool: "pump" };
 this.logger.debug("Requesting sell transaction", { mint: req.mint, amount: req.amount });
 const res = await fetch(this.apiBase + "/trade-local", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
 if (!res.ok) { const error = await res.text(); throw new Error("PumpPortal sell-token failed: " + error); }
 const data: SellTokenResponse = await res.json();
 const txBuffer = Buffer.from(data.transaction, "base64");
 const tx = VersionedTransaction.deserialize(txBuffer);
 this.logger.debug("Built sell transaction", { size: txBuffer.length });
 return tx;
 }
}


export interface Pump4DevClientOptions{apiBase?:string;apiKey:string;ipfs?:{pinataApiKey?:string;pinataSecretKey?:string}}export class Pump4DevClient{private readonly apiBase:string;private readonly apiKey:string;private readonly ipfsConfig?:{pinataApiKey?:string;pinataSecretKey?:string};private readonly logger=rootLogger.child("pump4dev");constructor(options:Pump4DevClientOptions){this.apiBase=options.apiBase??"https://pump4dev.fun/api/v1";this.apiKey=options.apiKey;this.ipfsConfig=options.ipfs}async uploadMetadataToIPFS(metadata:PumpTokenMetadata,imageBase64?:string):Promise<string>{if(!this.ipfsConfig?.pinataApiKey||!this.ipfsConfig?.pinataSecretKey){throw new Error("IPFS upload requires Pinata credentials (set PINATA_API_KEY and PINATA_SECRET_KEY)")}const FormData=require("form-data");const fetch=require("node-fetch");let imageUrl=metadata.image;if(imageBase64&&imageBase64.startsWith("data:")){const base64Data=imageBase64.split(",")[1];const mimeMatch=imageBase64.match(/^data:([^;]+);/);const mime=mimeMatch?.[1]??"image/png";const buffer=Buffer.from(base64Data??"","base64");const formData=new FormData();formData.append("file",buffer,{filename:"token.png",contentType:mime});const imgRes=await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS",{method:"POST",headers:{pinata_api_key:this.ipfsConfig.pinataApiKey,pinata_secret_api_key:this.ipfsConfig.pinataSecretKey,...formData.getHeaders()},body:formData});if(!imgRes.ok)throw new Error("Pinata image upload failed: "+await imgRes.text());const imgData=await imgRes.json();imageUrl="https://ipfs.io/ipfs/"+imgData.IpfsHash;this.logger.info("Uploaded image to IPFS",{url:imageUrl})}const metadataJson={name:metadata.name,symbol:metadata.symbol,description:metadata.description,image:imageUrl,twitter:metadata.twitter,telegram:metadata.telegram,website:metadata.website};const jsonRes=await fetch("https://api.pinata.cloud/pinning/pinJSONToIPFS",{method:"POST",headers:{"Content-Type":"application/json",pinata_api_key:this.ipfsConfig.pinataApiKey,pinata_secret_api_key:this.ipfsConfig.pinataSecretKey},body:JSON.stringify({pinataContent:metadataJson})});if(!jsonRes.ok)throw new Error("Pinata metadata upload failed: "+await jsonRes.text());const jsonData=await jsonRes.json();const metadataUri="https://ipfs.io/ipfs/"+jsonData.IpfsHash;this.logger.info("Uploaded metadata to IPFS",{uri:metadataUri});return metadataUri}async createToken(req:CreateTokenRequest):Promise<{tx:VersionedTransaction;mint:string}>{const fetch=require("node-fetch");let metadataUri=req.ipfsUri;if(!metadataUri&&this.ipfsConfig){const metadata:PumpTokenMetadata={name:req.name,symbol:req.symbol,description:req.description,image:"https://via.placeholder.com/512",twitter:req.twitter,telegram:req.telegram,website:req.website};metadataUri=await this.uploadMetadataToIPFS(metadata)}const mintKeypair=Keypair.generate();const mint=req.mint??mintKeypair.publicKey.toBase58();const payload={publicKey:req.publicKey,name:req.name,symbol:req.symbol,description:req.description??"",metadataUri:metadataUri??"",devBuyAmount:req.initialBuyAmount??0};this.logger.debug("Requesting create-token transaction (Pump4Dev)",{name:req.name,symbol:req.symbol});const res=await fetch(this.apiBase+"/create",{method:"POST",headers:{"Content-Type":"application/json","X-API-Key":this.apiKey},body:JSON.stringify(payload)});if(!res.ok){const error=await res.text();throw new Error("Pump4Dev create-token failed: "+error)}const data=await res.json();const txBuffer=Buffer.from(data.transaction,"base64");const tx=VersionedTransaction.deserialize(txBuffer);this.logger.info("Built create-token transaction (Pump4Dev)",{mint,size:txBuffer.length});return{tx,mint}}async buyToken(req:BuyTokenRequest):Promise<VersionedTransaction>{const fetch=require("node-fetch");const payload={publicKey:req.publicKey,mint:req.mint,solAmount:req.amount,slippageBps:req.slippageBps??500,pool:"pump",priorityFee:req.priorityFee??100000};this.logger.debug("Requesting buy transaction (Pump4Dev)",{mint:req.mint,amount:req.amount});const res=await fetch(this.apiBase+"/buy",{method:"POST",headers:{"Content-Type":"application/json","X-API-Key":this.apiKey},body:JSON.stringify(payload)});if(!res.ok){const error=await res.text();throw new Error("Pump4Dev buy-token failed: "+error)}const data=await res.json();const txBuffer=Buffer.from(data.transaction,"base64");const tx=VersionedTransaction.deserialize(txBuffer);this.logger.debug("Built buy transaction (Pump4Dev)",{size:txBuffer.length});return tx}async sellToken(req:SellTokenRequest):Promise<VersionedTransaction>{const fetch=require("node-fetch");const payload={publicKey:req.publicKey,mint:req.mint,tokenAmount:req.amount,slippageBps:req.slippageBps??500,pool:"pump",priorityFee:req.priorityFee??100000};this.logger.debug("Requesting sell transaction (Pump4Dev)",{mint:req.mint,amount:req.amount});const res=await fetch(this.apiBase+"/sell",{method:"POST",headers:{"Content-Type":"application/json","X-API-Key":this.apiKey},body:JSON.stringify(payload)});if(!res.ok){const error=await res.text();throw new Error("Pump4Dev sell-token failed: "+error)}const data=await res.json();const txBuffer=Buffer.from(data.transaction,"base64");const tx=VersionedTransaction.deserialize(txBuffer);this.logger.debug("Built sell transaction (Pump4Dev)",{size:txBuffer.length});return tx}}