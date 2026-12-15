sudo systemctl stop ftc-event-tracker.service
wget https://github.com/dogarethebest/ftc-event-tracker/archive/refs/heads/main.zip
unzip -o main.zip
rm main.zip
sudo systemctl start ftc-event-tracker.service