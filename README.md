# Rota CRM

Satış ekipleri için yerel müşteri, görüşme, arama aksiyonu ve teklif takibi.

## Gereksinimler

- Node.js 20.19 veya üzeri
- npm 10 veya üzeri

## İlk kurulum (Windows PowerShell)

```powershell
Copy-Item .env.example .env
notepad .env
npm install
npm run db:generate
npm run db:migrate
npm run dev
```

Önce `.env` dosyasında `CRM_USER_EMAIL` ve `CRM_USER_PASSWORD` değerlerini belirleyin; `SESSION_SECRET` için en az 32 karakterli, tahmin edilemez yeni bir değer üretin. `CRM_USER_ROLE` varsayılanı `SALES` olur; ekip görev ekranını kullanacak diğer rolleri `ADMIN`, `ACCOUNTING`, `PROCUREMENT` veya `PRODUCTION` olarak seçebilirsiniz. Sonra kalan komutları çalıştırın. Bu gizli dosyayı paylaşmayın veya Git'e eklemeyin.

PowerShell'de güvenli bir oturum anahtarı üretmek için:

```powershell
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(48))
```

`.env` değişikliklerinden sonra sunucuyu yeniden başlatın. Veritabanı `prisma/dev.db` içinde tutulur; bu dosya ve tüm müşteri bilgileri Git tarafından yok sayılır. Teklif ekleri `.env` içindeki `UPLOAD_DIR` ile belirlenen yerel klasörde saklanır. İlk kurulum boş bir çalışma alanı açar, örnek müşteri eklemez.

## Günlük geliştirme

`npm run dev` geliştirme sunucularını başlatır. Dağıtım benzeri yerel önizleme için `npm run build` ardından `npm run start` kullanın. `npm run lint`, `npm run db:validate` ve `npm run db:generate` denetim komutlarıdır. Şema değişikliklerinde `prisma/migrations` altına yeni, ileriye dönük migration ekleyin; mevcut migration dosyalarını değiştirmeyin. Yerel veritabanı için `npm run db:migrate` kullanın. Üretim açılışında migration'ları uygulamak için `npm run db:deploy` ayrıdır.

Yedek almak için sunucuyu durdurun ve veritabanı dosyasını kopyalayın:

```powershell
Copy-Item .\prisma\dev.db .\prisma\dev.db.backup
```

## İleride PostgreSQL ile web yayını

SQLite, bu tek kullanıcılı yerel kurulum için uygundur. Birden çok uygulama örneği ve eşzamanlı uzak kullanıcılar için SQLite dosyası ağ diskinde paylaşılamaz; bu projeyi web'de yayınlamadan önce PostgreSQL'e taşıyın.

Güvenli geçiş yolu:

1. Yayını durdurun, SQLite dosyasının yedeğini alın ve kaynak veritabanını salt okunur yapın.
2. Yönetilen PostgreSQL veritabanını kurun, güçlü gizli bilgileri yalnızca sunucu ortam değişkenlerinde tutun ve `DATABASE_URL` değerini sunucu çalışma ortamından sağlayın. Yerel SQLite URL'si `.env` içinde kalabilir.
3. Prisma sağlayıcısını PostgreSQL'e çevirin, yeni bir **ayrı PostgreSQL baseline** migration'ı üretin ve önce boş bir PostgreSQL veritabanına uygulayın. SQLite migration'larını PostgreSQL'e uygulamayın; SQL türleri ve migration geçmişleri birebir taşınmaz.
4. Müşteri, görüşme, aksiyon, teklif ve denetim kayıtlarını tenant ve ilişkiler korunarak, kimlikleri sabit tutan kontrollü bir aktarım komutuyla yeni veritabanına kopyalayın. Teklif sıra numaralarını ve yabancı anahtarları doğrulayın; kayıt silme veya üretimde `migrate reset` kullanmayın.
5. Toplam kayıt sayılarını ve örneklenmiş ilişkileri doğruladıktan sonra uygulamayı yeni bağlantıya alın. Eski SQLite yedeğini doğrulama ve geri dönüş tamamlanana kadar saklayın.
6. Web açılmadan önce yerel tek kullanıcı girişini kurumsal kimlik doğrulama, hız sınırlaması, CSRF koruması, rol/tenant üyeliği ve denetimli HTTPS oturumlarıyla değiştirin. Yüklenen belgeler için yerel dosya yolu yerine tenant kapsamlı S3 uyumlu nesne depolama adaptörü ve erişim politikası kullanın.

Bu başlangıç projesi canlı ortama deploy edilmez; kullanıcı oturumları ve gizli bilgiler yalnızca yerel makinede yapılandırılır.

## Teknoloji

- React 19, TypeScript 5 ve Vite 6
- Express 5 ve Zod girdi doğrulaması
- Prisma 6 ve SQLite (SQLite native paketi gerektirmez)
- Tüm satış verisi sorgularında oturumdan alınan tenant kapsamı
- Yönetici, muhasebe, satın alma ve üretim rollerinde ayrı görev ekranı; satış rolünde görev menüsü gösterilmez
