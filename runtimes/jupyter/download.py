from pytube import YouTube
import os

# URL of the video to be downloaded
def download_video(video_url):
    yt = YouTube(video_url)
    stream = yt.streams.filter(progressive=True, file_extension='mp4').order_by('resolution').desc().first()
    if not os.path.exists('/mnt/data/videos'):
        os.makedirs('/mnt/data/videos')
    download_path = stream.download(output_path='/mnt/data/videos')
    return download_path

download_url = download_video('#URL#')
download_url