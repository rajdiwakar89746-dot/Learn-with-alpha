import os, json, subprocess, asyncio
from pathlib import Path
from google import genai
import edge_tts

MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
VOICE = os.getenv("TTS_VOICE", "hi-IN-MadhurNeural")
OUT = Path("out")
OUT.mkdir(exist_ok=True)

def main():
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
    prompt = """हिंदी में शेयर बाजार की शिक्षा पर 45-60 सेकंड की YouTube Shorts स्क्रिप्ट बनाओ।
केवल सामान्य शिक्षा; किसी शेयर/कंपनी/ऐप का नाम, खरीद-बिक्री सलाह, टारगेट, लाइव भाव या मुनाफे का दावा नहीं।
विषय: Demat account क्या होता है?
JSON दो: {title, narration, on_screen}"""
    response = client.models.generate_content(model=MODEL, contents=prompt)
    raw = response.text.strip().replace("```json","").replace("```","")
    data = json.loads(raw[raw.find("{"):raw.rfind("}")+1])
    narration = data["narration"] + " यह वीडियो केवल शैक्षणिक जानकारी है, निवेश सलाह नहीं।"
    async def tts():
        await edge_tts.Communicate(narration, VOICE, rate="-5%").save(str(OUT/"voice.mp3"))
    asyncio.run(tts())
    # Simple branded vertical title/narration video using Pillow + ffmpeg
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("RGB",(1080,1920),(10,18,35)); draw=ImageDraw.Draw(img)
    font_path="/usr/share/fonts/truetype/noto/NotoSansDevanagari-Bold.ttf"
    try: font=ImageFont.truetype(font_path,72)
    except: font=ImageFont.load_default()
    lines=[data["title"],"",data["on_screen"],"Learn With Alpha","शिक्षा • जागरूकता • समझ"]
    y=450
    for line in lines:
        draw.text((80,y),line,font=font,fill="white"); y+=150
    img.save(OUT/"cover.png")
    subprocess.run(["ffmpeg","-y","-loop","1","-i",str(OUT/"cover.png"),"-i",str(OUT/"voice.mp3"),"-c:v","libx264","-tune","stillimage","-pix_fmt","yuv420p","-c:a","aac","-shortest","-t","70",str(OUT/"final.mp4")],check=True)
    print("VIDEO_CREATED:", OUT/"final.mp4")
if __name__=="__main__": main()
