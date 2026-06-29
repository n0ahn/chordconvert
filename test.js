import { GoogleGenAI } from '@google/genai';
import 'dotenv/config';

const API_KEY = process.env.GEMINI_API_KEY
const ai = new GoogleGenAI({ apiKey: API_KEY});

const interaction = await ai.interactions.create({
    model: "gemini-3.5-flash", 
    input: "How large is the eiffel tower"
});
console.log(interaction.output_text)