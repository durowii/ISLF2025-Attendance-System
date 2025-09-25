class QRAttendanceScanner {
    constructor() {
        this.video = document.getElementById('video');
        this.canvas = document.getElementById('canvas');
        this.ctx = this.canvas.getContext('2d');
        this.scanning = false;
        this.stream = null;
        this.scanInterval = null;
        this.lastScannedCode = null;
        this.lastScanTime = 0;
        this.scanCooldown = 2000; // 2s cooldown
        this.useLocalStorage = false;
        this.scanAttempts = 0;
        this.scannedQRCodes = new Set();

        this.initializeElements();
        this.bindEvents();
        this.loadAttendanceRecords();
    }

    initializeElements() {
        this.startBtn = document.getElementById('startBtn');
        this.stopBtn = document.getElementById('stopBtn');
        this.scanResult = document.getElementById('scanResult');
        this.status = document.getElementById('status');
        this.attendanceTable = document.getElementById('attendanceTable');
        this.recordCount = document.getElementById('recordCount');
        this.exportBtn = document.getElementById('exportBtn');
    }

    bindEvents() {
        this.startBtn.addEventListener('click', () => this.startScanner());
        this.stopBtn.addEventListener('click', () => this.stopScanner());
        this.exportBtn.addEventListener('click', () => this.exportToCSV());
        document.getElementById('manualBtn').addEventListener('click', () => {
            this.diagnoseScanner?.();
            this.addTestRecord?.();
        });
        document.getElementById('clearBtn').addEventListener('click', () => {
            this.clearScannedQRCodes();
        });
    }

    async startScanner() {
        try {
            this.updateStatus('Starting camera...');
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'environment' }
            });
            this.video.srcObject = this.stream;
            this.video.onloadedmetadata = () => {
                this.canvas.width = this.video.videoWidth;
                this.canvas.height = this.video.videoHeight;
                this.startScanning();
            };
            this.startBtn.disabled = true;
            this.stopBtn.disabled = false;
        } catch (error) {
            this.updateStatus('❌ Camera access failed. Please allow permissions.');
            console.error(error);
        }
    }

    startScanning() {
        this.scanning = true;
        this.scanInterval = setInterval(() => this.scanFrame(), 100);
        this.updateStatus('🔍 Scanning...');
    }

    async stopScanner() {
        this.scanning = false;
        if (this.scanInterval) clearInterval(this.scanInterval);
        if (this.stream) this.stream.getTracks().forEach(track => track.stop());
        this.video.srcObject = null;
        this.startBtn.disabled = false;
        this.stopBtn.disabled = true;

        if (this.scannedQRCodes.size > 0) {
            const confirmExport = confirm(`Stop scanning?\n${this.scannedQRCodes.size} records found.\nExport now?`);
            if (confirmExport) await this.exportToCSV();
        }
        this.updateStatus('📹 Scanner stopped.');
    }

    scanFrame() {
        if (!this.scanning || this.video.readyState !== this.video.HAVE_ENOUGH_DATA) return;

        this.ctx.drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);
        const imageData = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);

        if (code) this.handleQRDetected(code.data);
    }

    handleQRDetected(qrData) {
        const now = Date.now();
        if (this.lastScannedCode === qrData && now - this.lastScanTime < this.scanCooldown) return;
        if (this.scannedQRCodes.has(qrData)) {
            this.updateStatus('❌ Duplicate QR ignored');
            return;
        }

        this.lastScannedCode = qrData;
        this.lastScanTime = now;
        this.processQRData(qrData);
    }

    processQRData(qrData) {
        const { name, country } = this.parseQRContent(qrData);
        if (!name || !country) {
            this.displayError('Invalid QR', 'Format should be: LAST, First, Country');
            return;
        }

        this.showScanSuccess();
        this.scannedQRCodes.add(qrData);
        this.saveAttendance(name, country, qrData);
        this.displayScanResult({ name, country }, qrData);
    }

    parseQRContent(qrData) {
        const parts = qrData.split(',');
        if (parts.length >= 3) {
            return { name: `${parts[0].trim()}, ${parts[1].trim()}`, country: parts[2].trim() };
        }
        return { name: '', country: '' };
    }

    async saveAttendance(name, country, rawData) {
        const record = {
            id: this.generateId(),
            name, country,
            scan_timestamp: new Date().toISOString(),
            raw_qr_data: rawData
        };

        if (!this.useLocalStorage) {
            try {
                const response = await fetch('tables/attendance', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(record)
                });
                if (response.ok) {
                    this.loadAttendanceRecords();
                    return;
                }
                throw new Error('API error');
            } catch {
                this.useLocalStorage = true;
            }
        }

        this.saveToLocalStorage(record);
        this.loadAttendanceRecords();
    }

    saveToLocalStorage(record) {
        const records = this.getLocalStorageRecords();
        records.push(record);
        localStorage.setItem('qr_attendance_records', JSON.stringify(records));
    }

    getLocalStorageRecords() {
        return JSON.parse(localStorage.getItem('qr_attendance_records') || '[]');
    }

    async loadAttendanceRecords() {
        let records = [];
        if (!this.useLocalStorage) {
            try {
                const res = await fetch('tables/attendance?sort=scan_timestamp&limit=100');
                if (res.ok) {
                    const data = await res.json();
                    records = data.data || [];
                } else throw new Error();
            } catch {
                this.useLocalStorage = true;
            }
        }
        if (this.useLocalStorage) records = this.getLocalStorageRecords();
        this.displayAttendanceRecords(records);
        this.recordCount.textContent = records.length;
    }

    displayAttendanceRecords(records) {
        if (!records.length) {
            this.attendanceTable.innerHTML = `<tr><td colspan="5" class="text-center">No records yet</td></tr>`;
            return;
        }
        this.attendanceTable.innerHTML = records.map((r, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${this.escapeHtml(r.name)}</td>
                <td>${this.escapeHtml(r.country)}</td>
                <td>${new Date(r.scan_timestamp).toLocaleString()}</td>
                <td><button onclick="scanner.deleteRecord('${r.id}')">Delete</button></td>
            </tr>
        `).join('');
    }

    async deleteRecord(id) {
        if (!confirm('Delete this record?')) return;
        if (!this.useLocalStorage) {
            try {
                const res = await fetch(`tables/attendance/${id}`, { method: 'DELETE' });
                if (res.ok) return this.loadAttendanceRecords();
            } catch {
                this.useLocalStorage = true;
            }
        }
        let records = this.getLocalStorageRecords().filter(r => r.id !== id);
        localStorage.setItem('qr_attendance_records', JSON.stringify(records));
        this.loadAttendanceRecords();
    }

    async exportToCSV() {
        const records = this.useLocalStorage ? this.getLocalStorageRecords() :
            (await (await fetch('tables/attendance?limit=1000&sort=scan_timestamp')).json()).data;

        if (!records?.length) return alert('No records to export');

        const csv = ['No.,Name,Country,Timestamp'];
        records.forEach((r, i) => {
            csv.push(`${i + 1},"${r.name}","${r.country}","${r.scan_timestamp}"`);
        });

        const blob = new Blob([csv.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `attendance-${Date.now()}.csv`;
        link.click();
    }

    clearScannedQRCodes() {
        this.scannedQRCodes.clear();
        this.updateStatus('🔄 Cleared duplicate tracking');
    }

    generateId() {
        return `rec_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    }

    showScanSuccess() {
        this.updateStatus('✅ QR recorded');
    }

    displayScanResult(data) {
        this.scanResult.innerHTML = `<p><b>${data.name}</b> (${data.country}) recorded</p>`;
    }

    displayError(title, msg) {
        this.scanResult.innerHTML = `<p style="color:red"><b>${title}</b><br>${msg}</p>`;
    }

    escapeHtml(str) {
        return str.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m]));
    }

    updateStatus(msg) {
        this.status.textContent = msg;
        console.log('[STATUS]', msg);
    }
}
